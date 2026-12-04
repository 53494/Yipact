import json
import unittest
from unittest.mock import AsyncMock, Mock, patch
from xml.etree import ElementTree

from backend.core.schemas import DocRef, ProviderConfig, Segment, TranslationPayload
from backend.translation_agent.context_builder import build_translation_messages
from backend.translation_agent.loop import TranslationAgentLoop, format_segments
from backend.translation_agent.prompts import TRANSLATION_TOOL
from backend.translation_agent.trade_knowledge import TRADE_KNOWLEDGE, search_knowledge


class TradeContextTests(unittest.TestCase):
    def test_provider_schema_requires_all_insights_even_for_empty_greetings(self):
        parameters = TRANSLATION_TOOL["function"]["parameters"]
        self.assertIn("insights", parameters["required"])
        self.assertEqual(set(parameters["$defs"]["MessageInsights"]["required"]),
                         {"subtext", "risk", "suggested_questions", "uncertainty"})
        self.assertFalse(TranslationPayload(segments=[{"text": "Thanks!"}]).insights.suggested_questions)

    def test_coverage_and_acronym_boundaries(self):
        self.assertTrue(60 <= len(TRADE_KNOWLEDGE) <= 80)
        self.assertEqual(len({entry.category for entry in TRADE_KNOWLEDGE}), 6)
        self.assertEqual(len({entry.id for entry in TRADE_KNOWLEDGE}), len(TRADE_KNOWLEDGE))
        for entry in TRADE_KNOWLEDGE:
            self.assertTrue(entry.terms and entry.risk_signal and entry.definition)
        self.assertEqual(search_knowledge("cooperate at the airport", []), [])
        matches = search_knowledge("请先核验新账户的授权", ["FOB Shanghai"])
        self.assertEqual(matches[0].id, "bank_change")
        self.assertIn("fob", [entry.id for entry in matches])

    def test_static_prefix_and_dynamic_budgets(self):
        history = [{"original": "oldest-only-marker", "translation": ""}] * 8
        history += [{"original": "FOB CIF OA DDP CIP CFR MOQ PO D/P AQL ICC(A) " * 200,
                     "translation": "risk " * 300, "insights": {"risk": "never repeat this"}}] * 12
        current = {"original": "We will pay once our customer pays us.", "source_lang": "en", "target_lang": "zh"}
        sys, user = build_translation_messages(history, current, [])
        other, _ = build_translation_messages([], {**current, "original": "Thanks"}, [])
        self.assertEqual(sys, other)
        xml = ElementTree.fromstring("<system>" + sys["content"] + "</system>")
        for tag in ("role", "annotation_rules", "insights_rubric", "gold_few_shot_examples"):
            self.assertIsNotNone(xml.find(tag))
        examples = json.loads(xml.findtext("gold_few_shot_examples"))
        self.assertEqual(len(examples), 6)
        for example in examples:
            TranslationPayload.model_validate(example["steps"][-1]["arguments"])
        content = json.loads(user["content"])
        self.assertEqual(len(content["history"]), 12)
        self.assertLess(len(user["content"]), 15000)
        self.assertNotIn("oldest-only-marker", user["content"])
        self.assertNotIn("editorial_uncertainty", user["content"])
        snippets = content["reference_dialogues"]
        self.assertTrue(1 <= len(snippets) <= 3)
        self.assertEqual(snippets[0]["original"], current["original"])
        self.assertFalse({e["original"] for e in examples} & {e["original"] for e in snippets})
        self.assertEqual(len(content["trade_knowledge"]), 8)
        self.assertEqual(content["trade_knowledge"][0]["id"], "pay_when_paid")

    def test_current_and_last_four_drive_retrieval(self):
        history = [{"original": "bank details"}, {"original": "新订单的起订量是多少？"}]
        history += [{"original": "嗯"}] * 3
        _, user = build_translation_messages(history, {"original": "谢谢", "source_lang": "zh", "target_lang": "en"}, [])
        ids = [row["id"] for row in json.loads(user["content"])["trade_knowledge"]]
        self.assertIn("moq", ids)
        self.assertNotIn("bank_change", ids)

    def test_single_line_repairs_words_and_newlines(self):
        parts = [Segment(text="Under "), Segment(text="CIF\n", kind="term", note="Incoterm"),
                 Segment(text=", the date is being"), Segment(text="provisionally", kind="phrase"),
                 Segment(text=" reserved\nuntil Friday.")]
        formatted = format_segments(parts, "单句。", "en")
        self.assertEqual("".join(s.text for s in formatted), "Under CIF, the date is being provisionally reserved until Friday.")
        self.assertEqual(formatted[1].note, "Incoterm")
        self.assertEqual("".join(s.text for s in format_segments([Segment(text="Line one\nLine two")],
                         "第一行\n第二行", "en")), "Line one\nLine two")
        self.assertEqual("".join(s.text for s in format_segments([Segment(text="Pay"), Segment(text="Pal")],
                         "请使用PayPal。", "en")), "PayPal")


class TradeRepairTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.docs = Mock()
        self.docs.enrich_ref.side_effect = lambda code, ref: ref
        self.ref = DocRef(doc_id="q", filename="Q.txt", chunk_id="c1", excerpt="MOQ 750, unit price 18.40")
        self.docs.get_meeting_overview.return_value = [{"filename": "Q.txt", "keywords": ["MOQ"]}]
        self.current = {"original": "Can we use the quoted price?", "source_lang": "en", "target_lang": "zh"}
        self.submit = {"segments": [{"text": "能用原报价吗？"}], "insights": {"risk": "报价要求750件。"}}

    async def run_replies(self, sequence):
        replies = [{"tool_calls": [{"id": "call", "function": {"name": name, "arguments": json.dumps(args)}}]}
                   for name, args in sequence]
        self.model = AsyncMock(side_effect=replies)
        with patch("backend.translation_agent.loop.complete", self.model):
            return await TranslationAgentLoop(self.docs).translate(ProviderConfig(), "room", [], self.current)

    async def test_retry_missing_citation_and_match_bilingual_excerpt(self):
        self.docs.search.side_effect = [[], [], [self.ref]]
        cited = {"segments": [{"text": "能用"}, {"text": "原报价", "kind": "term", "refs": [self.ref.model_dump()]},
                              {"text": "吗？"}], "insights": self.submit["insights"]}
        result = await self.run_replies([("submit_translation", self.submit),
                                         ("search_meeting_docs", {"query": "价格"}),
                                         ("submit_translation", self.submit),
                                         ("submit_translation", self.submit),
                                         ("submit_translation", cited)])
        self.assertEqual(result.refs, [self.ref])
        self.assertEqual(result.segments[1].kind, "doc_ref")
        self.assertEqual(self.docs.search.call_args_list[-1].args[1], "MOQ")

    async def test_irrelevant_or_empty_results_do_not_force_false_citation(self):
        self.docs.search.return_value = [self.ref]
        clean = {"segments": [{"text": "能用原报价吗？"}], "insights": {"uncertainty": "适用价格待确认。"}}
        result = await self.run_replies([("search_meeting_docs", {"query": "terms"}), ("submit_translation", clean),
                                         ("submit_translation", clean)])
        self.assertEqual(result.refs, [])
        self.docs.search.return_value = []
        result = await self.run_replies([("search_meeting_docs", {"query": "terms"}), ("submit_translation", clean)])
        self.assertEqual(result.refs, [])

    async def test_language_mismatch_triggers_targeted_repair(self):
        self.docs.get_meeting_overview.return_value = []
        self.current = {"original": "必须先取得书面授权。", "source_lang": "zh", "target_lang": "en"}
        pieces = [{"text": "Written authorization must be obtained first."}]
        corrected = {"risk": "Using the trademark before approval could cause a dispute."}
        result = await self.run_replies([
            ("submit_translation", {"segments": pieces, "insights": {"risk": "取得授权之前不宜直接投入生产。"}}),
            ("submit_translation", {"segments": pieces, "insights": corrected}),
        ])
        self.assertEqual(result.insights.risk, corrected["risk"])
        self.assertIn("target_lang=en", self.model.call_args.args[1][-1]["content"])

    async def test_notes_follow_reader_language_after_tool_repair(self):
        self.docs.get_meeting_overview.return_value = []
        self.current = {"original": "Please confirm the deposit.", "source_lang": "en", "target_lang": "ko"}
        def annotated(note):
            return {"segments": [{"text": "계약금을 확인해 주세요.", "kind": "phrase", "note": note}]}
        corrected = "주문 전에 납부할 금액을 확인해 달라는 요청입니다."
        result = await self.run_replies([
            ("submit_translation", annotated("The buyer should verify when the deposit is due.")),
            ("submit_translation", annotated(corrected)),
        ])
        self.assertEqual(result.segments[0].note, corrected)
        self.assertIn('<reader_language code="ko">', self.model.call_args.args[1][0]["content"])

    async def test_quote_evidence_does_not_become_speaker_dialogue(self):
        self.docs.search.return_value = [self.ref]
        added = {"segments": [{"text": "能用原报价吗？"},
                              {"text": "（资料显示起订量为750件。）", "kind": "doc_ref", "refs": [self.ref.model_dump()]}]}
        clean = {"segments": [{"text": "能用"}, {"text": "原报价", "kind": "doc_ref", "refs": [self.ref.model_dump()],
                             "note": "资料显示起订量为750件。"}, {"text": "吗？"}]}
        result = await self.run_replies([("search_meeting_docs", {"query": "MOQ"}),
                                         ("submit_translation", added), ("submit_translation", clean)])
        self.assertEqual(result.translation, "能用原报价吗？")
        self.assertEqual(result.refs, [self.ref])

    async def test_document_anchor_does_not_cover_the_question(self):
        self.docs.search.return_value = [self.ref]
        ref = self.ref.model_dump()
        pieces = [{"text": "这个"}, {"text": "报价单价", "refs": [ref]}, {"text": "对420件的订单仍然适用吗？"}]
        wide = {"segments": [*pieces[:2], {**pieces[2], "refs": [ref]}]}
        result = await self.run_replies([("search_meeting_docs", {"query": "MOQ"}),
                                         ("submit_translation", wide), ("submit_translation", {"segments": pieces})])
        self.assertEqual([s.text for s in result.segments if s.refs], ["报价单价"])

    async def test_plain_business_translation_can_recover_technical_annotation(self):
        self.docs.get_meeting_overview.return_value = []
        self.current = {"original": "在CIF项下。", "source_lang": "zh", "target_lang": "en"}
        insights = {"subtext": "Discussing terms", "risk": "Risk transfer", "uncertainty": "Which port?",
                    "suggested_questions": ["Which port is named?"]}
        unmarked = {"segments": [{"text": "Under CIF."}], "insights": insights}
        marked = {"segments": [{"text": "Under "}, {"text": "CIF", "kind": "term", "note": "Cost, insurance and freight."},
                               {"text": "."}], "insights": insights}
        result = await self.run_replies([("submit_translation", unmarked), ("submit_translation", marked)])
        self.assertEqual(result.segments[1].kind, "term")
        self.assertEqual(result.translation, "Under CIF.")
