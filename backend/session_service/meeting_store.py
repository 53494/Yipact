"""Durable room state, audience-specific history cards and original documents."""

import json
import sqlite3
from dataclasses import asdict, replace
from pathlib import Path
from uuid import uuid4
from weakref import finalize

from pydantic import TypeAdapter

from backend.core.errors import ApiError
from backend.control_service.meeting_code import round_key, split_round
from backend.core.schemas import DocumentInfo
from backend.document_rag.indexer import Document, index_file
from .models import ActiveSession, CanonicalMessage, MemoState, ParticipantState, SideThread, TranslationView


def is_account(principal):
    return principal.startswith("account:")


views_adapter = TypeAdapter(dict[str, dict[str, TranslationView]])


def participant_data(participants):
    return {key: {**member.public(), "online": False} for key, member in participants.items()}


def room_data(room):
    return {
        "code": room.code, "formatted_code": room.formatted_code, "title": room.title,
        "started_at": room.started_at, "ended_at": room.ended_at, "continued_from": room.continued_from,
        "previous_message_count": room.previous_message_count,
        "participants": participant_data(room.participants), "reserved": participant_data(room.reserved),
        "messages": [asdict(msg) for msg in room.messages.values()],
        "views": views_adapter.dump_python(room.views, mode="json"),
        "memos": {key: memo.public() for key, memo in room.memos.items()}, "summaries": room.summaries,
        "side_threads": {key: {thread_id: {k: getattr(thread, k) for k in
                         ("history", "message", "selection", "view", "turns")} for thread_id, thread in threads.items()}
                         for key, threads in room.side_threads.items()},
    }


def load_room(data):
    fields = ("code", "formatted_code", "title", "started_at", "ended_at", "continued_from", "previous_message_count")
    room = ActiveSession(**{k: data[k] for k in fields}, participants={})
    room.ended = room.ended_at is not None
    for name in ("participants", "reserved"):
        setattr(room, name, {k: ParticipantState(k, **v) for k, v in data[name].items()})
    room.messages = {v["id"]: CanonicalMessage(**v) for v in data["messages"]}
    room.requests = {(m.sender_client_id, m.request_id): m.id for m in room.messages.values()}
    room.views = views_adapter.validate_python(data["views"])
    for viewers in room.views.values():
        for view in viewers.values():
            if view.status == "translating":
                view.status, view.error = "failed", "上次翻译尚未完成，请重试。"
    room.memos = {k: MemoState(**v) for k, v in data["memos"].items()}
    room.side_threads = {k: {t: SideThread(**v) for t, v in threads.items()}
                         for k, threads in data["side_threads"].items()}
    room.summaries = data["summaries"]
    return room


def history_card(room, viewer):
    summary = room.summaries.get(viewer, {})
    return {
        **room.info(viewer), "title": room.title, "started_at": room.started_at, "ended_at": room.ended_at,
        "participants": [{"display_name": p.display_name, "role": p.role, "language": p.language}
                         for p in room.participants.values()],
        "message_count": len(room.messages), "summary": summary.get("summary", ""),
        "summary_source": summary.get("summary_source", "empty"),
    }


class MeetingStore:
    def __init__(self, path, documents):
        if path and str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path or ":memory:"), check_same_thread=False)
        self.close = finalize(self, self.db.close)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS rooms (
                code TEXT PRIMARY KEY, ended_at TEXT, state TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS cards (
                principal TEXT NOT NULL, code TEXT NOT NULL, ended_at TEXT NOT NULL, card TEXT NOT NULL,
                PRIMARY KEY(principal, code)
            );
            CREATE INDEX IF NOT EXISTS cards_by_date ON cards(principal, ended_at DESC);
            CREATE TABLE IF NOT EXISTS meeting_documents (
                doc_id TEXT PRIMARY KEY, code TEXT NOT NULL, owner TEXT NOT NULL, info TEXT NOT NULL, original BLOB NOT NULL
            );
            CREATE INDEX IF NOT EXISTS documents_by_room ON meeting_documents(code);
        """)
        self.documents = documents
        if "round_id" not in {row[1] for row in self.db.execute("PRAGMA table_info(cards)")}:
            self.db.execute("ALTER TABLE cards ADD COLUMN round_id INTEGER NOT NULL DEFAULT 1")
            self.db.commit()

    def save(self, room):
        try:
            self._save(room)
        except sqlite3.Error:
            raise ApiError(503, "meeting_storage", "会议记录暂时无法保存，请稍后重试。") from None

    def _save(self, room):
        serialized = json.dumps(room_data(room), ensure_ascii=False, separators=(",", ":"))
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO rooms VALUES(?,?,?)", (room.code, room.ended_at, serialized))
            previous = {r[0] for r in self.db.execute("SELECT doc_id FROM meeting_documents WHERE code=?", (room.code,))}
            for doc in self.documents.for_meeting(room.code):
                if doc.info.doc_id in previous:
                    previous.remove(doc.info.doc_id)
                else:
                    self.db.execute("INSERT INTO meeting_documents VALUES(?,?,?,?,?)", (
                        doc.info.doc_id, room.code, doc.owner_client_id, doc.info.model_dump_json(), doc.original))
            self.db.executemany("DELETE FROM meeting_documents WHERE doc_id=?", [(d,) for d in previous])
            if room.ended:
                public_code, round_id = split_round(room.code)
                for principal in room.participants:
                    if is_account(principal):
                        self.db.execute("""
                            INSERT INTO cards(principal,code,ended_at,card,round_id) VALUES(?,?,?,?,?)
                            ON CONFLICT(principal,code) DO UPDATE SET ended_at=excluded.ended_at,
                                card=excluded.card, round_id=excluded.round_id
                            WHERE excluded.round_id >= cards.round_id
                        """, (principal, public_code, room.ended_at, json.dumps(history_card(room, principal),
                                                                               ensure_ascii=False), round_id))

    def __contains__(self, code):
        return self.db.execute("SELECT 1 FROM rooms WHERE code=?", (code,)).fetchone() is not None

    def document_room(self, doc_id, owner):
        row = self.db.execute("SELECT code FROM meeting_documents WHERE doc_id=? AND owner=?", (doc_id, owner)).fetchone()
        return row[0] if row else None

    def history(self, principal):
        rows = self.db.execute("SELECT card,round_id FROM cards WHERE principal=? ORDER BY ended_at DESC,code", (principal,))
        return [{**json.loads(card), "round_id": round_id} for card, round_id in rows]

    def archived_key(self, code, principal, round_id=None):
        row = self.db.execute("SELECT round_id FROM cards WHERE principal=? AND code=?", (principal, code)).fetchone()
        if row and (round_id is None or round_id <= row[0]):
            return round_key(code, round_id or row[0])
        return None

    def active(self):
        return [self.load(code) for code, in self.db.execute("SELECT code FROM rooms WHERE ended_at IS NULL")]

    def load(self, code):
        row = self.db.execute("SELECT state FROM rooms WHERE code=?", (code,)).fetchone()
        room = load_room(json.loads(row[0]))
        room.checkpoint = self.save
        for doc_id, owner, serialized_info, source in self.db.execute(
                "SELECT doc_id,owner,info,original FROM meeting_documents WHERE code=?", (code,)):
            if doc_id in self.documents.documents:
                continue
            info = DocumentInfo.model_validate_json(serialized_info)
            parsed, counts, lengths = index_file(info.filename, source)
            self.documents.save(Document(owner_client_id=owner, info=info, chunks=parsed.chunks, term_counts=counts,
                                         term_lengths=lengths, full_text=parsed.full_text, lines=parsed.lines,
                                         file_type=parsed.file_type, csv_rows=parsed.csv_rows,
                                         csv_display_rows=parsed.csv_display_rows, preview=parsed.preview,
                                         original=source), code)
        return room

    def copy_materials(self, old_code, new_code, state):
        # Separate document instances let later uploads/deletions leave the archived citations intact.
        replacements = {}
        for doc in self.documents.for_meeting(old_code):
            new_id = str(uuid4())
            replacements[doc.info.doc_id] = new_id
            self.documents.save(replace(doc, info=doc.info.model_copy(update={"doc_id": new_id})), new_code)

        def remap(node):
            if isinstance(node, list):
                for child in node:
                    remap(child)
            elif isinstance(node, dict):
                if "doc_id" in node and node["doc_id"] in replacements:
                    node["doc_id"] = replacements[node["doc_id"]]
                for child in node.values():
                    remap(child)

        remap(state["views"])
        remap(state["side_threads"])
