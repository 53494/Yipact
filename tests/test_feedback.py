import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from backend.core.config import ROOT
from backend.core.schemas import FeedbackCreate, ProviderConfig
from backend.feedback_service.store import FeedbackStore
from backend.main import create_app


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(TemporaryDirectory(dir=Path(__file__).parent))
        self.path = Path(folder) / "data" / "feedback.jsonl"
        self.client_id = str(uuid4())
        self.headers = {"X-Client-Id": self.client_id}
        self.api = self.enterContext(TestClient(create_app(
            ProviderConfig(), feedback_store=FeedbackStore(self.path), history_path=None)))
        self.body = {"content": "  导出会议纪要\n请保留分段。  ", "email": "demo+test@example.com",
                     "meta": {"page": "home", "theme": "dark", "language": "zh"}}

    def test_feedback_receipt_matches_utf8_record(self):
        self.assertEqual(FeedbackStore().path, ROOT / "data" / "feedback.jsonl")
        result = self.api.post("/api/feedback", headers=self.headers, json=self.body)
        self.assertEqual(result.status_code, 201)
        receipt = result.json()
        self.assertTrue(receipt["saved"])
        UUID(receipt["id"])
        self.assertIsNotNone(datetime.fromisoformat(receipt["created_at"]).tzinfo)
        line, = self.path.read_text(encoding="utf-8").splitlines()
        self.assertIn("会议纪要", line)
        self.assertEqual(json.loads(line), {**self.body, "content": self.body["content"].strip(),
                                            "client_id": self.client_id, "id": receipt["id"],
                                            "created_at": receipt["created_at"]})

    def test_rejected_feedback_creates_no_file(self):
        for bad in ({"content": "  "}, {"content": "字" * 4001}, {"email": "a@invalid"},
                    {"email": "a@@test.com"}, {"email": "a@example-.com"}, {"meta": "home"}):
            with self.subTest(fields=list(bad)):
                result = self.api.post("/api/feedback", headers=self.headers, json=self.body | bad)
                self.assertEqual(result.status_code, 422)
        self.assertEqual(self.api.post("/api/feedback", json=self.body).status_code, 400)
        self.assertFalse(self.path.exists())

    def test_concurrent_appends_survive_reopening(self):
        data = FeedbackCreate(**self.body)
        with ThreadPoolExecutor(max_workers=8) as pool:
            receipts = list(pool.map(lambda _: FeedbackStore(self.path).append(self.client_id, data), range(32)))
        rows = [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 32)
        self.assertEqual({r["id"] for r in rows}, {r.id for r in receipts})
