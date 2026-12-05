import json
import sqlite3
import tempfile
import unittest
from contextlib import asynccontextmanager, closing
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.account_service import SESSION_COOKIE
from backend.control_service.meeting_manager import MeetingManager
from backend.control_service.routes import router
from backend.core.schemas import ProviderConfig


CODE = "123456789"
ENDED = "2026-01-02T12:00:00+00:00"


def seed_legacy_room(path):
    # Literal pre-round schema and JSON: this fixture must not use the current serializer.
    participants = {
        "account:buyer": {"role": "host", "language": "zh", "display_name": "Buyer", "joined_at": ENDED},
        "account:seller": {"role": "guest", "language": "en", "display_name": "Seller", "joined_at": ENDED},
    }
    state = {
        "code": CODE, "formatted_code": "123-456-789", "title": "Legacy room",
        "started_at": ENDED, "ended_at": ENDED, "continued_from": None, "previous_message_count": 0,
        "participants": participants, "reserved": {}, "messages": [], "views": {}, "side_threads": {},
        "memos": {k: {"content": k + " private notes", "updated_at": ENDED} for k in participants},
        "summaries": {k: {"summary": "old summary", "summary_source": "extractive"} for k in participants},
    }
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE rooms(code TEXT PRIMARY KEY, ended_at TEXT, state TEXT NOT NULL);
            CREATE TABLE cards(principal TEXT NOT NULL, code TEXT NOT NULL, ended_at TEXT NOT NULL,
                               card TEXT NOT NULL, PRIMARY KEY(principal, code));
            CREATE TABLE meeting_documents(doc_id TEXT PRIMARY KEY, code TEXT NOT NULL, owner TEXT NOT NULL,
                                           info TEXT NOT NULL, original BLOB NOT NULL);
        """)
        db.execute("INSERT INTO rooms VALUES(?,?,?)", (CODE, ENDED, json.dumps(state)))
        for principal, member in participants.items():
            card = {"code": CODE, "formatted_code": "123-456-789", "role": member["role"], "status": "ended",
                    "title": "Legacy room", "started_at": ENDED, "ended_at": ENDED, "message_count": 0,
                    "summary": "old summary", "summary_source": "extractive",
                    "participants": list(participants.values())}
            db.execute("INSERT INTO cards VALUES(?,?,?,?)", (principal, CODE, ENDED, json.dumps(card)))


class SyntheticAccounts:
    def current(self, token):
        if token in {"buyer", "seller", "external"}:
            return {"id": token, "username": token, "email": token + "@example.test"}


class RoundAccess(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(tempfile.TemporaryDirectory())) / "synthetic.sqlite3"
        seed_legacy_room(self.db)
        self.tab = str(uuid4())

    def app(self):
        manager = MeetingManager(ProviderConfig(), history_path=self.db)

        @asynccontextmanager
        async def lifespan(_app):
            try:
                yield
            finally:
                await manager.shutdown()

        app = FastAPI(lifespan=lifespan)
        app.state.accounts = SyntheticAccounts()
        app.state.meetings = manager
        app.include_router(router)
        return TestClient(app)

    def headers(self, who, round_id=None):
        headers = {"X-Client-Id": self.tab}
        if who:
            headers["Cookie"] = f"{SESSION_COOKIE}={who}"
        if round_id:
            headers["X-Meeting-Round"] = str(round_id)
        return headers

    def test_old_card_migration_reopen_and_late_tab_writes(self):
        meeting = f"/api/meetings/{CODE}"
        memo = f"/api/sessions/{CODE}/memo"
        with self.app() as api:
            buyer = self.headers("buyer")
            card, = api.get("/api/meetings/history", headers=buyer).json()["meetings"]
            self.assertEqual((card["code"], card["round_id"], card["summary"]), (CODE, 1, "old summary"))
            replay = api.get(meeting + "/replay", headers=buyer).json()
            self.assertEqual((replay["round_id"], replay["memo"]["content"]), (1, "account:buyer private notes"))
            active = api.post(meeting + "/continue", headers=buyer).json()
            self.assertEqual((active["code"], active["round_id"], active["status"]), (CODE, 2, "waiting"))
            stale = self.headers("buyer", 1)
            fresh = self.headers("buyer", 2)
            self.assertEqual(api.put(memo, headers=stale, json={"content": "old tab edit"}).status_code, 200)
            self.assertEqual(api.get(memo, headers=fresh).json()["content"], "account:buyer private notes")
            self.assertEqual(api.get(memo + "?round_id=1", headers=buyer).json()["content"], "old tab edit")
            # A delayed click in the old tab cannot terminate or reconnect to the new room.
            api.post(meeting + "/leave", headers=stale)
            self.assertEqual(api.get(meeting, headers=fresh).json()["status"], "waiting")
            with self.assertRaises(WebSocketDisconnect):
                with api.websocket_connect(f"/ws/sessions/{CODE}?client_id={self.tab}&round_id=1", headers=buyer):
                    pass

        with self.app() as api:
            buyer = self.headers("buyer")
            self.assertEqual(api.get(meeting, headers=self.headers("buyer", 2)).json()["status"], "waiting")
            self.assertEqual(api.get(memo + "?round_id=1", headers=buyer).json()["content"], "old tab edit")
            self.assertEqual(api.post(meeting + "/leave", headers=self.headers("buyer", 2)).status_code, 200)
            cards = api.get("/api/meetings/history", headers=buyer).json()["meetings"]
            self.assertEqual([(c["code"], c["round_id"]) for c in cards], [(CODE, 2)])
            self.assertEqual(api.get(memo + "?round_id=1", headers=buyer).json()["content"], "old tab edit")

    def test_guest_and_external_account_cannot_access_either_round_or_take_reserved_seat(self):
        meeting = f"/api/meetings/{CODE}"
        with self.app() as api:
            self.assertEqual(api.post(meeting + "/continue", headers=self.headers("buyer")).status_code, 200)
            for actor in (None, "external"):
                credentials = self.headers(actor)
                for method, path in (("POST", meeting + "/continue"), ("GET", meeting + "/replay"),
                                     ("GET", meeting + "?round_id=1"), ("GET", meeting + "?round_id=2"),
                                     ("GET", f"/api/sessions/{CODE}/memo?round_id=1"),
                                     ("GET", f"/api/sessions/{CODE}/memo?round_id=2")):
                    with self.subTest(who=actor, path=path):
                        result = api.request(method, path, headers=credentials)
                        self.assertIn(result.status_code, (401, 403, 404), result.text)
                        self.assertNotIn("private notes", result.text)
                self.assertIn(api.post("/api/meetings/join", headers=credentials,
                                       json={"code": CODE}).status_code, (403, 404))
                with self.assertRaises(WebSocketDisconnect):
                    with api.websocket_connect(f"/ws/sessions/{CODE}?client_id={self.tab}&round_id=2",
                                               headers=credentials):
                        pass
            joined = api.post("/api/meetings/join", headers=self.headers("seller"), json={"code": CODE})
            self.assertEqual((joined.status_code, joined.json().get("status")), (200, "active"))
            self.assertEqual(joined.json()["memo"]["content"], "account:seller private notes")

    def test_unscoped_old_client_and_document_downloads_stay_in_their_round(self):
        meeting = f"/api/meetings/{CODE}"
        buyer = self.headers("buyer")
        prior = self.headers("buyer", 1)
        current = self.headers("buyer", 2)
        with self.app() as api:
            original = api.post("/api/documents/upload", headers=prior, data={"meeting_code": CODE},
                                files={"file": ("terms.txt", b"archived terms")}).json()["doc_id"]
            snapshot = api.post(meeting + "/continue", headers=buyer).json()
            copied = snapshot["documents"][0]["doc_id"]
            self.assertNotEqual(original, copied)
            for path in (meeting + "/leave", f"/api/sessions/{CODE}/messages"):
                result = api.post(path, headers=buyer, json={"request_id": str(uuid4()), "text": "old tab"})
                self.assertEqual(result.status_code, 409, result.text)
            with self.assertRaises(WebSocketDisconnect):
                with api.websocket_connect(f"/ws/sessions/{CODE}?client_id={self.tab}", headers=buyer):
                    pass
            for round_id, doc_id in ((1, original), (2, copied)):
                content = api.get(f"{meeting}/documents/{doc_id}/content?round_id={round_id}", headers=buyer).json()
                url = content["preview"]["original_url"]
                self.assertEqual(api.get(url, headers=buyer).content, b"archived terms")
                self.assertIn(api.get(url, headers=self.headers("external")).status_code, (403, 404))
            self.assertEqual(api.delete("/api/documents/" + copied, headers=prior).status_code, 409)
            self.assertEqual(api.delete("/api/documents/" + copied, headers=buyer).status_code, 409)
            self.assertEqual(api.delete("/api/documents/" + original, headers=prior).status_code, 200)
            self.assertEqual(api.get(meeting + "/documents", headers=current).json()["documents"][0]["doc_id"], copied)
            api.put("/api/client/language", json={"language": "fr"}, headers=buyer)
            fresh = api.get(meeting, headers=current).json()
            self.assertEqual(fresh["me"]["language"], snapshot["me"]["language"])
