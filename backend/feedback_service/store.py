import json
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from uuid import uuid4

from backend.core.config import ROOT
from backend.core.schemas import FeedbackCreate, FeedbackReceipt


class FeedbackStore:
    _write_lock = Lock()

    def __init__(self, path: Path = ROOT / "data" / "feedback.jsonl"):
        self.path = path

    def append(self, client_id: str, feedback: FeedbackCreate) -> FeedbackReceipt:
        receipt = FeedbackReceipt(id=str(uuid4()), created_at=datetime.now(UTC).isoformat())
        record = {"id": receipt.id, "created_at": receipt.created_at,
                  "client_id": client_id, **feedback.model_dump()}
        line = json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n"
        with self._write_lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8", newline="\n") as out:
                out.write(line)
        return receipt
