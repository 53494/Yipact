import base64
import io
import json
import threading
import unittest
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from docx import Document as WordDocument
from fastapi import HTTPException

from backend.core.schemas import DocRef, ProviderConfig
from backend.document_rag.indexer import DocumentStore
from backend.document_rag.parser import MAX_BYTES, WINDOW, parse_document
from backend.document_rag.retriever import DocumentRetriever


class ParserTests(unittest.TestCase):
    def test_supported_text_formats(self):
        examples = [
            ("合同.txt", "支付定金".encode("gb18030"), "支付定金"),
            ("offer.MD", "# 价格".encode("utf-16"), "价格"),
            ("terms.csv", b'item,price\r\n"case, sleeve",42', "case, sleeve | 42"),
            ("terms.json", b'{"term":"\\u5b9a\\u91d1"}', "定金"),
        ]
        for filename, data, expected in examples:
            with self.subTest(filename=filename):
                chunk, = parse_document(filename, data)
                self.assertEqual((chunk.filename, chunk.chunk_id, chunk.index), (filename, "c1", 0))
                self.assertIn(expected, chunk.text)

    def test_docx_paragraphs_and_tables(self):
        output = io.BytesIO()
        doc = WordDocument()
        doc.add_paragraph("首笔付款")
        doc.add_table(rows=1, cols=1).cell(0, 0).text = "Deposit 30%"
        doc.save(output)
        self.assertEqual(parse_document("订单.docx", output.getvalue())[0].text, "首笔付款\nDeposit 30%")

    def test_pdf_text_and_fallback(self):
        stream = zlib.compress(b"BT [(Pay ) -10 (30%)] TJ ET")
        pdf = b"%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\n" + stream + b"\nendstream"
        self.assertEqual(parse_document("offer.pdf", pdf)[0].text, "Pay 30%")
        ascii_pdf = (b"%PDF-1.4\n<< /Filter [/ASCII85Decode /FlateDecode] >>\nstream\n"
                     + base64.a85encode(stream) + b"~>\nendstream")
        self.assertEqual(parse_document("offer.pdf", ascii_pdf)[0].text, "Pay 30%")
        for data in [pdf + b"\ntrailer << /Encrypt 4 0 R >>", b"%PDF-1.4\n/Type /Page", b"broken"]:
            self.assertEqual(parse_document("image.pdf", data), [])

    def test_windows_and_errors(self):
        chunks = parse_document("note.txt", ("逐字报价" * WINDOW).encode())
        self.assertGreater(len(chunks), 1)
        for index, chunk in enumerate(chunks):
            self.assertEqual(chunk.chunk_id, f"c{index + 1}")
            self.assertLessEqual(len(chunk.text), WINDOW)
        for filename, data, status in [
            ("offer.docx", b"bad archive", 422), ("terms.json", b"[", 422),
            ("run.exe", b"test", 415), ("large.txt", b"x" * (MAX_BYTES + 1), 413),
        ]:
            with self.subTest(filename=filename), self.assertRaises(HTTPException) as error:
                parse_document(filename, data)
            self.assertEqual(error.exception.status_code, status)


class StoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_owner_binding_retrieval_and_deletion(self):
        store = DocumentStore()
        retriever = DocumentRetriever(store)
        terms = await store.upload("host", "付款条件.md", "FOB报价，首批定金需支付30%。".encode())
        other = await store.upload("guest", "route.txt", b"shipping route and delivery date")
        self.assertTrue(terms["keywords"])
        self.assertIn("首批", terms["summary"])
        with self.assertRaises(HTTPException) as denied:
            store.bind("host", "111111111", [terms["doc_id"], other["doc_id"]])
        self.assertEqual(denied.exception.status_code, 403)
        self.assertEqual(store.list_documents("111111111"), [])
        store.bind("guest", "222222222", [other["doc_id"]])
        store.bind("host", "111111111", [terms["doc_id"]])
        added = await store.upload("host", "shipping.txt", b"shipping route: Valencia", meeting_code="111111111")
        self.assertEqual(len(retriever.get_meeting_overview("111111111")), 2)
        for query in ("定金", "fob", "FOB报价"):
            ref, = retriever.search("111111111", query)
            self.assertIsInstance(ref, DocRef)
            self.assertEqual(ref.doc_id, terms["doc_id"])
            self.assertIn("30%", ref.excerpt)
        ref, = retriever.search("111111111", "shipping")
        self.assertEqual(ref.doc_id, added["doc_id"])
        self.assertEqual(retriever.search("222222222", "定金"), [])
        with self.assertRaises(HTTPException) as conflict:
            store.bind("host", "222222222", [terms["doc_id"]])
        self.assertEqual(conflict.exception.status_code, 409)
        with self.assertRaises(HTTPException):
            store.delete("guest", terms["doc_id"])
        store.delete("host", terms["doc_id"])
        self.assertEqual(retriever.search("111111111", "定金"), [])

    async def test_unreadable_pdf_and_long_terms_remain_uploadable(self):
        store = DocumentStore()
        scan = await store.upload("host", "scan.pdf", b"%PDF-1.4\n/Type /Page")
        self.assertEqual((scan["status"], scan["chunk_count"]), ("ready", 0))
        self.assertEqual((scan["summary"], scan["keywords"]), ("", []))
        long_word = await store.upload("host", "part.txt", b"x" * 5000)
        self.assertGreater(long_word["chunk_count"], 1)

    async def test_model_summary_over_http_and_local_fallback(self):
        bodies = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                bodies.append((self.path, body))
                if body["model"] == "unavailable":
                    self.send_error(503)
                    return
                content = (json.dumps({"summary": "定金条款", "keywords": ["payment"]})
                           if body["model"] == "working" else "not JSON")
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"choices": [{"message": {"content": content}}]}).encode())

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        store = DocumentStore()
        for model in ("working", "unavailable", "malformed"):
            provider = ProviderConfig(base_url=f"http://127.0.0.1:{server.server_port}/v1", model=model)
            info = await store.upload("host", "terms.md", b"Deposit due in July.", provider)
            self.assertEqual(info["summary"], "定金条款" if model == "working" else "Deposit due in July.")
            self.assertTrue(info["keywords"])
        self.assertEqual([path for path, _ in bodies], ["/v1/chat/completions"] * 3)
