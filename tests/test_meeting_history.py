import json
import asyncio
import sqlite3
import tempfile
import threading
import unittest
import pymupdf
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.account_service import SESSION_COOKIE
from backend.core.schemas import DocRef, MessageInsights, ProviderConfig, Segment
from backend.main import create_app
from backend.translation_agent.loop import TranslationResult


class TestAccounts:
    def current(self, token):
        return {"id": token, "username": token} if token in {"buyer", "seller", "other"} else None


class MeetingHistory(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.database = Path(directory) / "rooms.sqlite3"
        self.tab = str(uuid4())
        self.start()

    def start(self):
        self.app = create_app(ProviderConfig(), account_service=TestAccounts(), history_path=self.database)
        self.api = TestClient(self.app)
        self.api.__enter__()
        self.addCleanup(self.stop, self.api)

    def stop(self, client):
        if client is self.api:
            client.__exit__(None, None, None)
            self.api = None

    def request(self, method, path, account=None, status=200, **kwargs):
        headers = {"X-Client-Id": self.tab}
        if account:
            headers["Cookie"] = f"{SESSION_COOKIE}={account}"
        response = self.api.request(method, "/api/" + path, headers=headers, **kwargs)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_archive_isolated_after_restart_and_continuation(self):
        doc = self.request("POST", "documents/upload", "buyer", files={"file": ("terms.txt", b"FOB Shanghai")})
        room = self.request("POST", "meetings", "buyer", json={"doc_ids": [doc["doc_id"]], "title": "FOB order"})
        code = room["code"]
        session = f"sessions/{code}/"
        meeting = f"meetings/{code}"
        self.request("POST", "meetings/join", "seller", json={"code": code, "language": "en"})
        self.request("PUT", session + "memo", "seller", json={"content": "seller ONLY"})
        self.request("PUT", session + "memo", "buyer", json={"content": "buyer ONLY"})
        self.request("PUT", "client/llm", "seller", json={"base_url": "http://localhost", "model": "test"})

        async def translate(**kwargs):
            ref = DocRef(doc_id=doc["doc_id"], filename="terms.txt", chunk_id="c1", excerpt="FOB Shanghai")
            return TranslationResult(translation="Private translation",
                                     segments=[Segment(text="Private translation", refs=[ref])],
                                     refs=[ref], tool_trace=[], insights=MessageInsights(risk="Private risk"))

        async def summary(provider, messages):
            prompt = json.loads(messages[1]["content"])
            self.assertEqual(prompt["messages"], [{"role": "host", "original": "交货港是上海"}])
            self.assertNotIn("ONLY", str(messages))
            self.assertNotIn("Private risk", str(messages))
            return {"content": "Delivery port is Shanghai."}
        with patch.object(self.app.state.meetings.sessions.agent, "translate", translate), \
                patch("backend.translation_agent.meeting_summary.complete", summary):
            sent = self.request("POST", session + "messages", "buyer",
                                json={"text": "交货港是上海", "request_id": str(uuid4())})
            self.request("POST", meeting + "/leave", "seller")
        self.stop(self.api)
        self.start()

        self.request("GET", "meetings/history", status=401)
        self.assertEqual(self.request("GET", "meetings/history", "other"), {"meetings": []})
        self.request("GET", meeting, "other", 404)
        seller_card, = self.request("GET", "meetings/history", "seller")["meetings"]
        self.assertEqual((seller_card["code"], seller_card["summary_source"], seller_card["summary"]),
                         (code, "ai", "Delivery port is Shanghai."))
        self.assertEqual([p["display_name"] for p in seller_card["participants"]], ["buyer", "seller"])
        seller = self.request("GET", meeting, "seller")
        self.assertEqual(seller["messages"][0]["translation"], "Private translation")
        self.assertEqual(seller["messages"][0]["insights"]["risk"], "Private risk")
        self.assertEqual(seller["memo"]["content"], "seller ONLY")
        self.assertEqual(seller["status"], "ended")
        buyer = self.request("GET", meeting, "buyer")
        self.assertEqual(buyer["messages"][0]["id"], sent["message"]["id"])
        self.assertNotIn("Private", str(buyer))
        self.assertNotIn("seller ONLY", str(buyer))
        self.request("POST", session + "messages", "seller", 409, json={"request_id": str(uuid4()), "text": "blocked"})
        self.request("GET", meeting + "/documents/" + doc["doc_id"] + "/content", "seller")
        async def answer(**kwargs):
            self.assertIn("Private translation", str(kwargs["history"]))
            return "Private side answer"

        async def assist(**kwargs):
            self.assertNotIn("buyer ONLY", str(kwargs))
            return "Confirm FOB."

        with patch.object(self.app.state.meetings.sessions.side_agent, "answer", answer), \
             patch.object(self.app.state.meetings.sessions.memo_agent, "assist", assist):
            side = self.request("POST", session + "side", "seller", json={
                "message_id": sent["message"]["id"], "view": "translation", "selection": "translation"})
            side_path = session + "side/" + side["side_id"]
            self.assertEqual(self.request("POST", side_path, "seller", json={"text": "Meaning?"})["reply"], "Private side answer")
            self.request("POST", side_path, "buyer", 404, json={"text": "Meaning?"})
            assisted = self.request("POST", session + "memo/ai-assist", "seller", json={"instruction": "Summarize"})
            self.assertIn("Confirm FOB.", assisted["content"])
        self.request("PUT", session + "memo", "seller", json={"content": "after replay"})
        next_room = self.request("POST", meeting + "/continue", "seller")
        new_code = next_room["code"]
        self.assertEqual((new_code, next_room["formatted_code"], next_room["round_id"]),
                         (code, room["formatted_code"], 2))
        self.assertEqual((next_room["status"], next_room["peer"]), ("waiting", None))
        self.assertEqual(next_room["messages"][0]["translation"], seller["messages"][0]["translation"])
        self.assertEqual(next_room["memo"]["content"], "after replay")
        doc_copy, = next_room["documents"]
        self.assertEqual(next_room["messages"][0]["refs"][0]["doc_id"], doc_copy["doc_id"])
        self.assertEqual(next_room["messages"][0]["segments"][0]["refs"][0]["doc_id"], doc_copy["doc_id"])
        self.assertEqual(self.request("GET", meeting + "/replay", "seller")["messages"][0]["refs"][0]["doc_id"], doc["doc_id"])
        contents = self.request("GET", f"meetings/{new_code}/documents/{doc_copy['doc_id']}/content", "seller")
        self.assertEqual(contents["full_text"], "FOB Shanghai")
        self.assertIn(new_code, contents["preview"]["original_url"])
        self.request("POST", "meetings/join", "other", 403, json={"code": new_code})
        self.request("GET", f"meetings/{new_code}", "buyer", 403)
        self.assertEqual(self.request("GET", "meetings/history", "buyer")["meetings"][0]["code"], code)
        self.stop(self.api)
        self.start()
        self.assertEqual(self.request("GET", "bootstrap", "seller")["active_meeting"]["round_id"], 2)
        paired = self.request("POST", meeting + "/continue", "buyer")
        self.assertEqual((paired["code"], paired["status"], paired["memo"]["content"]), (new_code, "active", "buyer ONLY"))
        self.assertEqual(self.request("POST", meeting + "/continue", "seller")["code"], new_code)
        self.request("POST", meeting + "/leave?round_id=1", "buyer")
        self.assertEqual(self.request("GET", meeting, "buyer")["status"], "active")
        self.request("POST", session + "messages?round_id=1", "buyer", 409,
                     json={"text": "stale replay", "request_id": str(uuid4())})
        self.request("POST", session + "messages", "buyer", 409,
                     json={"text": "unscoped old tab", "request_id": str(uuid4())})
        self.request("PUT", session + "memo?round_id=1", "buyer", json={"content": "past round"})
        self.assertEqual(self.request("GET", session + "memo?round_id=2", "buyer")["content"], "buyer ONLY")
        self.request("POST", f"meetings/{new_code}/leave?round_id=2", "buyer")
        self.request("PUT", session + "memo?round_id=1", "buyer", json={"content": "edited old replay"})
        cards = self.request("GET", "meetings/history", "buyer")["meetings"]
        self.assertEqual([(card["code"], card["round_id"]) for card in cards], [(code, 2)])
        self.assertEqual(self.request("GET", meeting + "/replay", "seller")["round_id"], 2)

    def test_solo_history_never_opens_its_second_seat(self):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((40, 50), "Original invoice")
            data = pdf.tobytes()
        original = self.request("POST", "documents/upload", "buyer", files={"file": ("invoice.pdf", data)})
        code = self.request("POST", "meetings", "buyer", json={"doc_ids": [original["doc_id"]]})["code"]
        meeting = f"meetings/{code}"
        preview = self.request("GET", f"{meeting}/documents/{original['doc_id']}/content", "buyer")["preview"]
        self.request("POST", meeting + "/leave", "buyer")
        self.request("POST", "meetings/join", "other", 404, json={"code": code})
        resumed = self.request("POST", "meetings/join", "buyer", json={"code": code})
        self.assertEqual((resumed["status"], resumed["code"], resumed["round_id"]), ("waiting", code, 2))
        self.request("DELETE", f"documents/{resumed['documents'][0]['doc_id']}?round_id=2", "buyer")
        raw = self.api.get(preview["original_url"], headers={"X-Client-Id": self.tab, "Cookie": f"{SESSION_COOKIE}=buyer"})
        self.assertEqual((raw.status_code, raw.content), (200, data))
        self.request("POST", "meetings/join", "other", 403, json={"code": code})
        self.request("POST", "meetings/join", status=403, json={"code": code})
        self.request("POST", meeting + "/continue", "other", 403)
        self.request("POST", meeting + "/leave?round_id=2", "buyer")
        self.assertEqual(len(self.request("GET", "meetings/history", "buyer")["meetings"]), 1)

    def test_live_guest_restart_and_guest_archive_access(self):
        created = self.request("POST", "meetings", json={})
        code = created["code"]
        key = str(uuid4())
        send = f"sessions/{code}/messages"
        first = self.request("POST", send, json={"request_id": key, "text": "100 units"})
        self.stop(self.api)
        self.start()
        self.assertEqual(self.request("GET", "bootstrap")["active_meeting"]["code"], code)
        self.assertEqual(self.request("POST", send, json={"request_id": key, "text": "100 units"}), first)
        self.request("POST", send, status=409, json={"request_id": key, "text": "different"})
        self.request("POST", f"meetings/{code}/leave")
        self.request("GET", f"meetings/{code}", status=404)
        self.request("GET", "meetings/history", status=401)
        self.assertEqual(self.request("GET", "meetings/history", "other")["meetings"], [])
        self.assertIsNotNone(self.app.state.meetings.archive.db.execute(
            "SELECT ended_at FROM rooms WHERE code=?", (code,)).fetchone()[0])

    def test_simultaneous_continuation_reunites_original_accounts(self):
        code = self.request("POST", "meetings", "buyer", json={})["code"]
        self.request("POST", "meetings/join", "seller", json={"code": code})
        self.request("POST", f"meetings/{code}/leave", "buyer")
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.request, "POST", f"meetings/{code}/continue", actor)
                       for actor in ("buyer", "seller")]
            results = [future.result() for future in futures]
        self.assertEqual(results[0]["code"], results[1]["code"])
        self.assertEqual((results[0]["code"], results[0]["round_id"], results[1]["round_id"]), (code, 2, 2))
        self.assertEqual(sorted(r["status"] for r in results), ["active", "waiting"])

    def test_eviction_keeps_inflight_replay_edits_on_one_room(self):
        service = self.app.state.meetings
        service.replay_cache_limit = 1
        doc = self.request("POST", "documents/upload", "buyer", files={"file": ("a.txt", b"A")})
        first = self.request("POST", "meetings", "buyer", json={"doc_ids": [doc["doc_id"]]})["code"]
        self.request("POST", f"meetings/{first}/leave", "buyer")
        self.assertNotIn(first, service.sessions.sessions)
        self.assertNotIn(doc["doc_id"], service.store.documents)
        second = self.request("POST", "meetings", "buyer", json={})["code"]
        self.request("POST", f"meetings/{second}/leave", "buyer")
        started, resume = threading.Event(), threading.Event()

        async def assist(**kwargs):
            started.set()
            await asyncio.to_thread(resume.wait, 5)
            return "older AI edit"

        path = f"sessions/{first}/memo"
        with patch.object(service.sessions.memo_agent, "assist", assist), ThreadPoolExecutor(1) as pool:
            future = pool.submit(self.request, "POST", path + "/ai-assist", "buyer", 409,
                                 json={"current_content": "draft"})
            try:
                self.assertTrue(started.wait(4))
                self.request("GET", f"meetings/{second}", "buyer")
                self.request("PUT", path, "buyer", json={"content": "newer manual edit"})
            finally:
                resume.set()
            future.result()
        self.assertLessEqual(len(service.replay_cache), 1)
        self.assertEqual(self.request("GET", path, "buyer")["content"], "newer manual edit")

    def test_failed_checkpoint_requires_durable_retry(self):
        service = self.app.state.meetings
        doc = self.request("POST", "documents/upload", "buyer", files={"file": ("terms.txt", b"terms")})
        unavailable = sqlite3.OperationalError("test-only storage failure")
        with patch.object(service.archive, "_save", side_effect=unavailable):
            self.request("POST", "meetings", "buyer", 503, json={"doc_ids": [doc["doc_id"]]})
        code = self.request("POST", "meetings", "buyer", json={"doc_ids": [doc["doc_id"]]})["code"]
        path = f"sessions/{code}/messages"
        body = {"text": "Only once", "request_id": str(uuid4())}
        with patch.object(service.archive, "_save", side_effect=unavailable):
            self.request("POST", path, "buyer", 503, json=body)
            self.request("GET", f"meetings/{code}", "buyer", 503)
        sent = self.request("POST", path, "buyer", json=body)["message"]
        with patch.object(service.archive, "_save", side_effect=unavailable):
            self.request("POST", f"meetings/{code}/leave", "buyer", 503)
        self.assertEqual(self.request("GET", f"meetings/{code}", "buyer")["status"], "waiting")
        self.request("POST", f"meetings/{code}/leave", "buyer")
        self.stop(self.api)
        self.start()
        self.assertEqual(self.request("GET", f"meetings/{code}", "buyer")["messages"], [sent])

    def test_archived_translation_retry_delivers_without_socket(self):
        code = self.request("POST", "meetings", "buyer", json={})["code"]
        self.request("POST", "meetings/join", "seller", json={"code": code})
        path = f"sessions/{code}/messages"
        first = self.request("POST", path, "buyer", json={"text": "FOB", "request_id": str(uuid4())})["message"]
        self.request("POST", f"meetings/{code}/leave", "buyer")

        async def translate(**kwargs):
            return TranslationResult(segments=[Segment(text="FOB translation")], translation="FOB translation",
                                     refs=[], tool_trace=[])

        with patch.object(self.app.state.meetings.sessions.agent, "translate", translate):
            retried = self.request("POST", f"{path}/{first['id']}/retry", "seller")["message"]
        self.assertEqual((retried["translation"], retried["translation_status"]), ("FOB translation", "ready"))
