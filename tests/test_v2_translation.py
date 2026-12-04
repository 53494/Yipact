import csv
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pydantic import ValidationError

from backend.core.schemas import MessageInsights, ProviderConfig, Segment, TranslationPayload
from backend.translation_agent.context_builder import build_translation_messages
from backend.translation_agent.corpus_loader import CORPUS_PATH, load_corpus_examples, gold_examples
from backend.translation_agent.loop import TranslationAgentLoop
from backend.translation_agent.prompts import TRANSLATION_TOOL


class TranslationV2Tests(unittest.TestCase):
    def test_corpus_order_and_static_document_demo(self):
        current = {"original": "Hello", "source_lang": "en", "target_lang": "zh"}
        context = json.loads(build_translation_messages([], current, [])[1]["content"])
        with CORPUS_PATH.open(encoding="utf-8-sig", newline="") as source:
            rows = list(csv.DictReader(source))
        examples = load_corpus_examples()
        self.assertEqual([e["original"] for e in examples], [r["消息原文"] for r in rows])
        self.assertEqual(len(examples), 15)
        self.assertEqual(examples[0]["source_annotations"][0]["kind"], "term")
        self.assertEqual(examples[0]["source_annotations"][1]["kind"], "phrase")
        self.assertEqual(context["reference_dialogues"], [])
        search, submit = gold_examples()[-1]["steps"]
        self.assertEqual(search["name"], "search_meeting_docs")
        self.assertEqual(submit["name"], "submit_translation")
        sample = TranslationPayload.model_validate(submit["arguments"])
        cited, = [part for part in sample.segments if part.kind == "doc_ref"]
        self.assertEqual(cited.refs[0].model_dump(), search["result"][0])
        self.assertLessEqual(len(cited.text), 20)
        self.assertEqual(context["meeting_documents"], [])

    def test_model_tool_schema_and_v1_fallbacks(self):
        schema = TRANSLATION_TOOL["function"]["parameters"]
        self.assertIn("insights", schema["properties"])
        kinds = schema["$defs"]["Segment"]["properties"]["kind"]["enum"]
        self.assertEqual(set(kinds), {"plain", "phrase", "term", "doc_ref"})
        result = TranslationPayload(segments=[{"text": "Hi", "note": " "}, {"text": "!", "note": "语气"}])
        self.assertEqual([part.kind for part in result.segments], ["plain", "phrase"])
        self.assertIsNone(result.segments[0].note)
        self.assertEqual(result.insights, MessageInsights())
        ref = {"doc_id": "q", "filename": "Q.txt", "chunk_id": "c1", "excerpt": "FOB Shenzhen"}
        self.assertEqual(Segment(text="FOB", note="报价单", refs=[ref]).kind, "doc_ref")
        self.assertEqual(Segment(text="FOB", kind="term", note="贸易术语").kind, "term")
        with self.assertRaises(ValidationError):
            Segment(text="MOQ", kind="doc_ref")

    def test_placeholder_cleaning(self):
        empty = {"subtext": None, "risk": None, "suggested_questions": [], "uncertainty": None}
        for token in ("", "   ", "none", " None ", "NULL", "无", "N/A", "暂无"):
            with self.subTest(token=token):
                insights = MessageInsights(subtext=token, risk=token, suggested_questions=[token, None],
                                           uncertainty=token)
                self.assertEqual(insights.model_dump(), empty)
                self.assertEqual(MessageInsights(suggested_questions=token).suggested_questions, [])


class TranslationLoopV2Tests(unittest.IsolatedAsyncioTestCase):
    async def test_submit_returns_normalized_insights_and_preserves_spacing(self):
        retriever = Mock()
        retriever.get_meeting_overview.return_value = []
        args = {"segments": [{"text": "By "}, {"text": "Friday", "kind": "phrase", "note": "Deadline"},
                             {"text": "."}],
                "insights": {"risk": "  Late delivery  ", "subtext": "None", "uncertainty": "无",
                             "suggested_questions": ["  ", "When? ", "Where?", "n/a", "How?", "Why?"]}}
        reply = {"tool_calls": [{"function": {"name": "submit_translation", "arguments": json.dumps(args)}}]}
        with patch("backend.translation_agent.loop.complete", AsyncMock(return_value=reply)):
            result = await TranslationAgentLoop(retriever).translate(
                ProviderConfig(), "123456789", [], {"source_lang": "zh", "target_lang": "en", "original": "周五前。"}
            )
        self.assertEqual(result.translation, "By Friday.")
        self.assertEqual(result.insights.model_dump(), {
            "subtext": None, "risk": "Late delivery", "uncertainty": None,
            "suggested_questions": ["When?", "Where?", "How?"],
        })
