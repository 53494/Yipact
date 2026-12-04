import asyncio
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi import HTTPException

from backend.core.schemas import DocRef, ProviderConfig
from backend.document_rag.indexer import DocumentStore
from backend.document_rag.retriever import DocumentRetriever
from backend.translation_agent.loop import TranslationAgentLoop
from backend.translation_agent.side_agent import SideAgent


REF = DocRef(doc_id="doc-1", filename="交货条款.md", chunk_id="c1", excerpt="FOB Shanghai")


class MeetingDocs:
    def __init__(self):
        self.searches = []

    def get_meeting_overview(self, meeting_code):
        return [{"doc_id": REF.doc_id, "filename": REF.filename}]

    def search(self, meeting_code, query, top_k):
        self.searches.append((meeting_code, query, top_k))
        return [REF]

    def enrich_ref(self, meeting_code, ref):
        return ref


class ModelHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append((self.path, self.headers.get("Authorization"), body))
        if not self.server.replies:
            self.send_error(500)
            return
        response = {"choices": [{"message": self.server.replies.pop(0)}]}
        data = json.dumps(response).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


def tool(name, arguments):
    return {"role": "assistant", "content": None, "tool_calls": [{
        "id": "call-1", "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)},
    }]}


class TranslationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), ModelHandler)
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.worker.join)
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.server.requests = []
        self.server.replies = []
        self.provider = ProviderConfig(base_url=f"http://127.0.0.1:{self.server.server_port}/v1",
                                       model="reader-model", api_key="test-only")
        self.docs = MeetingDocs()
        self.params = dict(provider=self.provider, meeting_code="123456789",
                           history=[{"original": "报价呢？", "is_mine": True}],
                           current={"id": "m1", "original": "按上次的FOB条款", "source_lang": "zh"},
                           target_lang="en")

    def translate(self):
        return asyncio.run(TranslationAgentLoop(self.docs).translate(**self.params))

    def test_search_repair_and_submit(self):
        self.server.replies = [
            tool("search_meeting_docs", {"query": "FOB 条款"}),
            tool("submit_translation", {"segments": [{"text": "FOB", "refs": [
                {**REF.model_dump(), "doc_id": "other-meeting"}]}]}),
            tool("submit_translation", {"segments": [
                {"text": "Under the previous "},
                {"text": "FOB terms.", "note": "See delivery terms.", "refs": [REF.model_dump()]},
            ]}),
        ]
        result = self.translate()
        self.assertEqual(result.translation, "Under the previous FOB terms.")
        self.assertEqual(result.refs, [REF])
        self.assertEqual(result.segments[1].refs, [REF])
        self.assertEqual(result.tool_trace, ["search_meeting_docs", "submit_translation"])
        self.assertEqual(self.docs.searches, [("123456789", "FOB 条款", 3)])
        path, auth, request = self.server.requests[0]
        self.assertEqual(path, "/v1/chat/completions")
        self.assertEqual(auth, "Bearer test-only")
        self.assertEqual(request["model"], "reader-model")
        current = json.loads(request["messages"][1]["content"])["current"]
        self.assertEqual(current["target_language"], "English")
        tool_reply = self.server.requests[1][2]["messages"][-1]
        self.assertEqual(tool_reply["role"], "tool")
        self.assertEqual(tool_reply["tool_call_id"], "call-1")
        self.assertEqual(json.loads(tool_reply["content"]), [REF.model_dump()])
        self.assertIn("feedback", json.loads(self.server.requests[2][2]["messages"][-1]["content"]))

    def test_three_repairs_then_fail(self):
        malformed = tool("submit_translation", {})
        malformed["tool_calls"][0]["function"]["arguments"] = '{"segments"'
        self.server.replies = [malformed] * 4
        with self.assertRaises(HTTPException) as exc:
            self.translate()
        self.assertEqual(exc.exception.status_code, 502)
        self.assertEqual(len(self.server.requests), 4)

    def test_submitted_clauses_receive_distinct_server_anchors(self):
        store = DocumentStore()
        text = "报价📦\n贸易条件 FOB Shanghai\n交期 30 days"
        info = asyncio.run(store.upload("host", "offer.md", text.encode(), meeting_code=self.params["meeting_code"]))
        self.docs = DocumentRetriever(store)
        source, = self.docs.search(self.params["meeting_code"], "FOB")
        self.assertEqual((source.start_line, source.end_line, source.matched_text), (1, 3, text))
        citation = {"doc_id": info["doc_id"], "filename": "offer.md", "chunk_id": "c1"}
        clauses = ["FOB Shanghai", "30 days"]
        refs = [{**citation, "excerpt": clause} for clause in clauses]
        refs[0].update(start_line=99, end_offset=99999, matched_text="fiction")
        self.server.replies = [
            tool("search_meeting_docs", {"query": "FOB"}),
            tool("submit_translation", {"segments": [
                {"text": "Under our previous arrangement for "},
                {"text": "delivery", "refs": [refs[0]]},
                {"text": " and "},
                {"text": "timing", "refs": [refs[1]]},
                {"text": "."},
            ]}),
        ]
        result = self.translate()
        self.assertEqual([part.refs[0] for part in result.segments if part.refs], result.refs)
        self.assertEqual(len(result.refs), len(clauses))
        for line_no, (ref, clause) in enumerate(zip(result.refs, clauses), 2):
            self.assertEqual((ref.start_line, ref.end_line, ref.matched_text), (line_no, line_no, clause))
            self.assertEqual((ref.start_offset, ref.end_offset), (text.index(clause), text.index(clause) + len(clause)))
        search_result, = json.loads(self.server.requests[1][2]["messages"][-1]["content"])
        fields = {*citation, "excerpt"}
        self.assertEqual(set(search_result), fields)
        submit_schema = self.server.requests[1][2]["tools"][0]["function"]["parameters"]
        self.assertEqual(set(submit_schema["$defs"]["DocRef"]["properties"]), fields)

    def test_search_cannot_exceed_five_rounds(self):
        self.server.replies = [tool("search_meeting_docs", {"query": "FOB"})] * 5
        with self.assertRaises(HTTPException):
            self.translate()
        self.assertEqual(len(self.server.requests), 5)

    def test_invalid_key_has_safe_error(self):
        self.params["provider"] = ProviderConfig(base_url=self.provider.base_url,
                                                 model=self.provider.model, api_key="secret\nvalue")
        with self.assertRaises(HTTPException) as exc:
            self.translate()
        self.assertEqual(exc.exception.status_code, 422)
        self.assertNotIn("secret", exc.exception.detail)
        self.assertFalse(self.server.requests)

    def test_side_answer_uses_reader_context_and_thread(self):
        self.server.replies = [{"role": "assistant", "content": " Clause de livraison. "}]
        thread = [{"role": "user", "content": "Et ici ?"}]
        reply = asyncio.run(SideAgent(self.docs).answer(
            provider=self.provider, meeting_code=self.params["meeting_code"], history=self.params["history"],
            language="fr", message=self.params["current"], selection="FOB", view="original", thread=thread,
        ))
        self.assertEqual(reply, "Clause de livraison.")
        request = self.server.requests[0][2]
        self.assertNotIn("tools", request)
        self.assertEqual(request["messages"][-1], thread[-1])
        context = json.loads(request["messages"][1]["content"])
        self.assertEqual(context["reader_language"], "Français")
        self.assertEqual(context["selection"], "FOB")
        self.assertEqual(context["meeting_documents"][0]["doc_id"], REF.doc_id)
