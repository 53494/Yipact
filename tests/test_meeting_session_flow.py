import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from urllib.parse import quote
from uuid import uuid4

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.core.schemas import ProviderConfig
from backend.main import create_app


class ModelServer(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = body["model"]
        self.server.calls.append((self.path, self.headers.get("Authorization"), body))
        if model == "offline":
            self.send_error(503)
            return
        if "tools" in body:
            self.server.release.wait(5)
            context = json.loads(body["messages"][1]["content"])
            text = model + "/" + context["current"]["target_lang"] + "/" + context["current"]["original"]
            segment = {"text": text, "note": None}
            last = body["messages"][-1]
            if last["role"] == "tool":
                segment.update(note="Source: delivery terms", refs=json.loads(last["content"]))
            if context["meeting_documents"] and last["role"] != "tool":
                name, args = "search_meeting_docs", {"query": "FOB Shanghai"}
            else:
                name, args = "submit_translation", {"segments": [segment]}
                if model == "v2-reader":
                    args["insights"] = {"risk": "确认交期", "subtext": "暂无",
                                        "suggested_questions": ["无", "何时交付？"]}
            msg = {"tool_calls": [{"id": name, "type": "function",
                                   "function": {"name": name, "arguments": json.dumps(args)}}]}
        else:
            if model == "slow-editor":
                self.server.edit_started.set()
                self.server.release.wait(5)
            msg = {"content": model + " private answer"}
        data = json.dumps({"choices": [{"message": msg}]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


class MeetingFlow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), ModelServer)
        worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        worker.start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(worker.join)
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.server.calls = []
        self.server.release = threading.Event()
        self.server.edit_started = threading.Event()
        self.server.release.set()
        self.api = self.enterContext(TestClient(create_app(ProviderConfig(), history_path=None)))
        self.host, self.guest, self.other = (str(uuid4()) for _ in range(3))
        self.path = "/api/meetings"

    def request(self, method, url, who, status=200, **kwargs):
        response = self.api.request(method, url, headers={"X-Client-Id": who}, **kwargs)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def model(self, who, name):
        profile = self.request("PUT", "/api/client/llm", who, json={
            "base_url": f"http://127.0.0.1:{self.server.server_port}/{name}/v1/",
            "api_key": name + "-secret", "model": name,
        })
        self.assertNotIn("secret", str(profile))
        return profile

    def socket(self, who):
        return self.api.websocket_connect(f"/ws/sessions/{self.code}?client_id={who}")

    def event(self, ws, expected):
        packet = ws.receive_json()
        self.assertEqual(packet["type"], expected)
        return packet["payload"]

    def create(self, docs=None):
        snap = self.request("POST", self.path, self.host,
                            json={"doc_ids": docs or [], "language": "zh", "title": ""})
        self.code = snap["code"]
        self.room = self.path + "/" + self.code
        self.session = "/api/sessions/" + self.code
        self.assertRegex(snap["formatted_code"], r"^\d{3}-\d{3}-\d{3}$")
        self.assertEqual(snap["status"], "waiting")
        return snap

    def join(self, who, status=200):
        return self.request("POST", self.path + "/join", who, status,
                            json={"code": self.code, "language": "en"})

    def send(self, who, text, key=None):
        return self.request("POST", self.session + "/messages", who,
                            json={"request_id": key or str(uuid4()), "text": text})["message"]

    def test_two_way_delivery_refresh_and_private_followup(self):
        self.create()
        self.model(self.host, "host")
        self.model(self.guest, "guest")
        with self.socket(self.host) as h:
            self.event(h, "session.snapshot")
            self.join(self.guest)
            self.event(h, "meeting.peer_joined")
            with self.socket(self.guest) as g:
                self.event(g, "session.snapshot")
                self.event(h, "meeting.peer_status")
                self.server.release.clear()
                key = str(uuid4())
                first = self.send(self.host, "报价", key)
                for ws in (h, g):
                    created = self.event(ws, "message.created")["message"]
                    self.assertEqual(created["translation_status"], "translating")
                    self.assertEqual(created["original"], "报价")
                self.server.release.set()
                translated = self.event(g, "message.translated")["message"]
                self.assertEqual(translated["translation"], "guest/en/报价")
                self.assertEqual(self.event(h, "message.translated")["message"]["segments"], [])
                self.assertEqual(self.send(self.host, "报价", key)["id"], first["id"])
                self.send(self.guest, "Delivery?")
                for ws in (g, h):
                    self.event(ws, "message.created")
                self.assertEqual(self.event(h, "message.translated")["message"]["translation"], "host/zh/Delivery?")
                self.event(g, "message.translated")
                bootstrap = self.request("GET", "/api/bootstrap", self.guest)
                self.assertEqual(bootstrap["active_meeting"]["code"], self.code)
                with self.socket(self.guest) as refreshed:
                    snap = self.event(refreshed, "session.snapshot")
                    self.assertEqual(snap, self.request("GET", self.room, self.guest))
                    self.assertEqual(len(snap["messages"]), 2)
                    self.assertEqual(snap["messages"][0], translated)
                    self.event(h, "meeting.peer_status")
                    side = self.request("POST", self.session + "/side", self.guest, json={
                        "message_id": first["id"], "view": "translation", "selection": "报价",
                    })
                    self.assertEqual(side["reply"], "guest private answer")
                    thread = self.session + "/side/" + side["side_id"]
                    self.request("POST", thread, self.host, 404, json={"text": "read"})
                    self.request("DELETE", thread, self.host, 404)
                    self.request("PUT", "/api/client/language", self.guest, json={"language": "ar"})
                    self.event(h, "meeting.peer_status")
                    self.request("POST", thread, self.guest, json={"text": "private question"})
                    messages = self.server.calls[-1][2]["messages"]
                    self.assertIn('<reader_language code="ar">', messages[0]["content"])
                    self.assertEqual(json.loads(messages[1]["content"])["reader_language"], "العربية")
                    self.assertEqual(messages[-1]["content"], "private question")
                    self.request("DELETE", thread, self.guest)
                    self.request("POST", thread, self.guest, 404, json={"text": "closed"})
                    h.send_json({"type": "ping"})
                    self.event(h, "pong")
                    self.assertNotIn("private", str(self.request("GET", self.room, self.host)))
        expected = ["guest", "host", "guest", "guest"]
        self.assertEqual([body["model"] for _, _, body in self.server.calls], expected)
        for (path, auth, _), name in zip(self.server.calls, expected):
            self.assertEqual((path, auth), (f"/{name}/v1/chat/completions", f"Bearer {name}-secret"))

    def test_pending_retry_and_membership(self):
        self.create()
        pending = self.send(self.host, "FOB")
        self.assertEqual(pending["translation_status"], "pending")
        self.model(self.guest, "offline")
        with self.socket(self.host) as h:
            self.event(h, "session.snapshot")
            self.join(self.guest)
            self.event(h, "meeting.peer_joined")
            self.event(h, "message.translation_failed")
            self.assertEqual(self.join(self.guest)["status"], "active")
            self.join(self.other, 409)
            self.request("GET", self.room, self.other, 403)
            self.request("GET", self.room + "/documents", self.other, 403)
            with self.assertRaises(WebSocketDisconnect) as rejected:
                with self.socket(self.other):
                    pass
            self.assertEqual(rejected.exception.code, 4403)
            self.model(self.guest, "fixed")
            self.request("PUT", "/api/client/language", self.guest, json={"language": "zh"})
            self.event(h, "meeting.peer_status")
            self.request("POST", f"{self.session}/messages/{pending['id']}/retry", self.guest)
            self.event(h, "message.created")
            self.event(h, "message.translated")
            self.assertEqual(self.request("GET", self.room, self.guest)["messages"][0]["translation"], "fixed/zh/FOB")
            self.request("POST", self.room + "/leave", self.guest)
            self.event(h, "meeting.ended")
        for member in (self.host, self.guest):
            self.assertIsNone(self.request("GET", "/api/bootstrap", member)["active_meeting"])
        self.join(self.other, 404)

    def test_upload_bind_append_and_delete(self):
        upload_url = "/api/documents/upload"
        files = {"file": ("报价.md", "FOB Shanghai 报价".encode())}
        doc = self.request("POST", upload_url, self.host, files=files)
        docs = [doc["doc_id"]]
        self.request("POST", self.path, self.other, 403, json={"doc_ids": docs})
        self.assertEqual(self.create(docs)["documents"], [doc])
        with self.socket(self.host) as ws:
            self.event(ws, "session.snapshot")
            more = self.request("POST", upload_url, self.host, files=files, data={"meeting_code": self.code})
            self.assertEqual(self.event(ws, "document.added")["document"], more)
            self.request("POST", upload_url, self.other, 403, files=files, data={"meeting_code": self.code})
            self.request("DELETE", "/api/documents/" + more["doc_id"], self.other, 403)
            self.request("DELETE", "/api/documents/" + more["doc_id"], self.host)
            self.assertEqual(self.event(ws, "document.removed"), {"doc_id": more["doc_id"]})
            self.assertEqual(self.request("GET", self.room + "/documents", self.host)["documents"], [doc])

    def test_document_content_member_access_and_meeting_isolation(self):
        text = "# Delivery\n\nFOB Shanghai"
        doc = self.request("POST", "/api/documents/upload", self.host, files={"file": ("terms.MD", text.encode())})
        self.create([doc["doc_id"]])
        self.join(self.guest)
        content = "/documents/" + doc["doc_id"] + "/content"
        endpoint = self.room + content
        for client in (self.host, self.guest):
            view = self.request("GET", endpoint, client)
            self.assertEqual(
                {key: view[key] for key in ("doc_id", "filename", "size_bytes", "summary", "keywords")},
                {key: doc[key] for key in ("doc_id", "filename", "size_bytes", "summary", "keywords")},
            )
            self.assertEqual((view["file_type"], view["line_count"], view["full_text"]), ("md", 3, text))
            self.assertEqual(view["lines"], [
                {"line_no": 1, "text": "# Delivery", "start_offset": 0, "end_offset": 10},
                {"line_no": 2, "text": "", "start_offset": 11, "end_offset": 11},
                {"line_no": 3, "text": "FOB Shanghai", "start_offset": 12, "end_offset": len(text)},
            ])
            self.assertEqual(view["chunks"], [{"chunk_id": "c1", "start_line": 1, "end_line": 3,
                                               "start_offset": 0, "end_offset": len(text)}])
            self.assertIsNone(view["csv_headers"])
            source = self.api.get(view["preview"]["original_url"], headers={"X-Client-Id": client})
            self.assertEqual(source.status_code, 200)
            self.assertEqual(source.content, text.encode())
        original = endpoint.removesuffix("content") + "original"
        self.request("GET", original, self.other, 403)
        self.assertEqual(self.api.get(endpoint).status_code, 400)
        self.request("GET", endpoint, "invalid-id", 400)
        self.request("GET", endpoint, self.other, 403)
        other_room = self.request("POST", self.path, self.other, json={})
        self.request("GET", self.path + "/" + other_room["code"] + content, self.other, 404)
        self.request("GET", original.replace(self.room, self.path + "/" + other_room["code"]), self.other, 404)
        with self.socket(self.guest) as guest:
            self.event(guest, "session.snapshot")
            self.request("DELETE", "/api/documents/" + doc["doc_id"], self.host)
            self.assertEqual(self.event(guest, "document.removed"), {"doc_id": doc["doc_id"]})
        self.request("GET", endpoint, self.guest, 404)

    def test_uploaded_clause_reaches_translated_segment(self):
        doc = self.request("POST", "/api/documents/upload", self.host,
                           files={"file": ("terms.md", b"Delivery: FOB Shanghai, 30 days.")})
        self.create([doc["doc_id"]])
        self.model(self.guest, "reader")
        self.join(self.guest)
        with self.socket(self.guest) as ws:
            self.event(ws, "session.snapshot")
            self.send(self.host, "请确认 FOB 交付条款。")
            self.event(ws, "message.created")
            message = self.event(ws, "message.translated")["message"]
        ref, = message["segments"][0]["refs"]
        excerpt = "Delivery: FOB Shanghai, 30 days."
        self.assertEqual(ref, {"doc_id": doc["doc_id"], "filename": "terms.md", "chunk_id": "c1",
                               "excerpt": excerpt, "matched_text": excerpt, "start_line": 1, "end_line": 1,
                               "start_offset": 0, "end_offset": len(excerpt)})
        self.assertEqual(message["refs"], [ref])
        self.assertEqual(self.request("GET", self.room, self.guest)["messages"], [message])

    def test_header_and_credential_redaction(self):
        self.assertEqual(self.api.get("/api/bootstrap").status_code, 400)
        error = self.request("PUT", "/api/client/llm", self.host, 422,
                             json={"base_url": "broken", "model": "", "api_key": "must-never-echo"})
        self.assertNotIn("must-never-echo", str(error))
        self.model(self.host, "test")
        changed = self.request("PUT", "/api/client/llm", self.host,
                               json={"base_url": "http://localhost/v1", "model": "new"})
        self.assertFalse(changed["llm"]["has_key"])
        default = self.request("PUT", "/api/client/llm", self.host, json={"use_default": True})
        self.assertTrue(default["llm"]["using_default"])

    def test_v2_private_memo_assist_and_refresh(self):
        doc = self.request("POST", "/api/documents/upload", self.host,
                           files={"file": ("terms.md", b"FOB Shanghai")})
        self.create([doc["doc_id"]])
        self.model(self.guest, "v2-reader")
        self.join(self.guest)
        memo = self.session + "/memo"
        self.request("GET", memo, self.other, 403)
        initial = self.request("GET", memo, self.guest)
        self.assertEqual(initial["content"], "")
        self.request("PUT", memo, self.host, json={"content": "HOST_PRIVATE"})
        self.request("PUT", memo, self.guest, json={"content": "待更新"})
        self.request("PUT", memo, self.guest, 422, json={"content": "x" * 100001})
        with self.socket(self.host) as host:
            self.event(host, "session.snapshot")
            self.send(self.host, "FOB 起运港待确认")
            self.assertIsNone(self.event(host, "message.created")["message"]["insights"])
            self.assertIsNone(self.event(host, "message.translated")["message"]["insights"])
            with self.socket(self.guest) as guest:
                snap = self.event(guest, "session.snapshot")
                message = snap["messages"][0]
                self.assertEqual(message["insights"], {"risk": "确认交期", "subtext": None,
                                                       "suggested_questions": ["何时交付？"], "uncertainty": None})
                self.assertEqual(message["segments"][0]["kind"], "doc_ref")
                self.assertEqual(snap["memo"]["content"], "待更新")
                self.event(host, "meeting.peer_status")
                updated = self.request("POST", memo + "/ai-assist", self.guest,
                                       json={"current_content": "# 手记\n客户编号 A9", "instruction": "整理待办"})
                self.assertIn("客户编号 A9", updated["content"])
                self.assertIn("v2-reader private answer", updated["content"])
                host.send_json({"type": "ping"})
                self.event(host, "pong")
                _, auth, call = self.server.calls[-1]
                context = json.loads(call["messages"][1]["content"])
                self.assertEqual(auth, "Bearer v2-reader-secret")
                self.assertEqual(context["current_content"], "# 手记\n客户编号 A9")
                self.assertEqual(context["instruction"], "整理待办")
                self.assertEqual(context["reader_language"], "English")
                self.assertEqual(context["meeting_documents"][0]["doc_id"], doc["doc_id"])
                self.assertEqual(context["history"][0]["original"], "FOB 起运港待确认")
                self.assertNotIn("HOST_PRIVATE", str(call))
            with self.socket(self.guest) as refreshed:
                self.assertEqual(self.event(refreshed, "session.snapshot")["memo"], updated)
        self.assertEqual(self.request("GET", self.room, self.host)["memo"]["content"], "HOST_PRIVATE")

    def test_edit_during_assist_and_model_failure_keep_draft(self):
        self.create()
        memo = self.session + "/memo"
        self.model(self.host, "slow-editor")
        self.server.release.clear()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(self.api.post, memo + "/ai-assist", headers={"X-Client-Id": self.host},
                                 json={"current_content": "初稿"})
            try:
                self.assertTrue(self.server.edit_started.wait(5))
                self.assertEqual(self.request("GET", memo, self.host)["content"], "初稿")
                self.request("PUT", memo, self.host, json={"content": "编辑期间补记"})
            finally:
                self.server.release.set()
            self.assertEqual(future.result(timeout=10).status_code, 409)
        self.assertEqual(self.request("GET", memo, self.host)["content"], "编辑期间补记")
        self.model(self.host, "offline")
        self.request("POST", memo + "/ai-assist", self.host, 502, json={"current_content": "最新草稿"})
        self.assertEqual(self.request("GET", memo, self.host)["content"], "最新草稿")

    def test_memo_export_downloads(self):
        from docx import Document
        import pymupdf

        self.create()
        self.join(self.guest)
        memo = self.session + "/memo"
        text = "# 会议进度\n\n- **交付日期**待确认"
        types = {"txt": "text/plain; charset=utf-8", "pdf": "application/pdf",
                 "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
        for format, mime in types.items():
            with self.subTest(format=format):
                body = {"format": format, "filename": "客户纪要"}
                if format == "txt":
                    body["content"] = text
                result = self.api.post(memo + "/export", headers={"X-Client-Id": self.host}, json=body)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.headers["Content-Type"], mime)
                self.assertEqual(result.headers["Content-Disposition"],
                                 f"""attachment; filename="memo.{format}"; filename*=UTF-8''{quote('客户纪要')}.{format}""")
                if format == "docx":
                    extracted = "".join(p.text for p in Document(BytesIO(result.content)).paragraphs)
                elif format == "pdf":
                    with pymupdf.open(stream=result.content, filetype="pdf") as pdf:
                        extracted = "".join(page.get_text() for page in pdf)
                else:
                    extracted = result.content.decode("utf-8")
                self.assertIn("会议进度", extracted)
                self.assertIn("交付日期", extracted)
        self.assertEqual(self.request("GET", memo, self.host)["content"], text)
        self.assertEqual(self.request("GET", memo, self.guest)["content"], "")
        self.request("POST", memo + "/export", self.other, 403, json={"format": "pdf"})
