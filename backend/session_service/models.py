import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException

from backend.core.schemas import DocRef, Language, MessageInsights, Role, Segment, Status


def now() -> str:
    return datetime.now(UTC).isoformat()


@dataclass(frozen=True)
class CanonicalMessage:
    request_id: str
    sender_client_id: str
    sender_role: Role
    source_lang: Language
    original: str
    id: str = field(default_factory=lambda: str(uuid4()))
    created_at: str = field(default_factory=now)


@dataclass
class TranslationView:
    target_lang: Language
    status: Status = "translating"
    translation: str = ""
    segments: list[Segment] = field(default_factory=list)
    refs: list[DocRef] = field(default_factory=list)
    insights: MessageInsights = field(default_factory=MessageInsights)
    error: str | None = None
    tool_trace: list[str] = field(default_factory=list)


@dataclass
class ParticipantState:
    client_id: str
    role: Role
    language: Language
    online: bool = False
    joined_at: str = field(default_factory=now)
    translation_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)

    def public(self) -> dict:
        # The per-tab id doubles as a credential. Never send it to the peer.
        return {"role": self.role, "language": self.language, "online": self.online,
                "joined_at": self.joined_at}


@dataclass
class SideThread:
    history: list[dict]
    message: dict
    selection: str
    view: str
    turns: list[dict] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass(frozen=True)
class MemoState:
    content: str = ""
    updated_at: str = field(default_factory=now)

    def public(self) -> dict:
        return {"content": self.content, "updated_at": self.updated_at}


@dataclass
class ActiveSession:
    code: str
    formatted_code: str
    title: str
    participants: dict[str, ParticipantState]
    messages: dict[str, CanonicalMessage] = field(default_factory=dict)
    views: dict[str, dict[str, TranslationView]] = field(default_factory=dict)
    requests: dict[tuple[str, str], str] = field(default_factory=dict)
    side_threads: dict[str, dict[str, SideThread]] = field(default_factory=dict)
    memos: dict[str, MemoState] = field(default_factory=dict)
    tasks: set[asyncio.Task] = field(default_factory=set)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    ended: bool = False

    @asynccontextmanager
    async def transaction(self):
        async with self.lock:
            if self.ended:
                raise HTTPException(404, "会议已结束。")
            yield

    def peer(self, client_id: str):
        return next((p for key, p in self.participants.items() if key != client_id), None)

    def info(self, viewer: str) -> dict:
        return {"code": self.code, "formatted_code": self.formatted_code,
                "role": self.participants[viewer].role,
                "status": "active" if len(self.participants) == 2 else "waiting"}

    def message(self, message_id: str) -> CanonicalMessage:
        if message_id not in self.messages:
            raise HTTPException(404, "找不到消息。")
        return self.messages[message_id]

    def project_message(self, msg: CanonicalMessage, viewer_client_id: str) -> dict:
        mine = msg.sender_client_id == viewer_client_id
        views = self.views[msg.id]
        view = next(iter(views.values()), None) if mine else views.get(viewer_client_id)
        visible = view is not None and not mine
        return {
            "id": msg.id, "request_id": msg.request_id, "is_mine": mine, "sender_role": msg.sender_role,
            "source_lang": msg.source_lang, "target_lang": view.target_lang if view else None,
            "original": msg.original, "created_at": msg.created_at,
            "translation_status": view.status if view else "pending",
            "translation_error": view.error if view else None,
            "translation": view.translation if visible else "",
            "segments": [s.model_dump() for s in view.segments] if visible else [],
            "refs": [r.model_dump() for r in view.refs] if visible else [],
            "insights": view.insights.model_dump() if visible and view.status == "ready" else None,
        }

    def history(self, viewer: str, before: str | None = None) -> list[dict]:
        result = []
        for msg in self.messages.values():
            if msg.id == before:
                break
            result.append(self.project_message(msg, viewer))
        return result

    def project_snapshot(self, viewer: str, documents: list[dict]) -> dict:
        peer = self.peer(viewer)
        return {**self.info(viewer), "title": self.title, "me": self.participants[viewer].public(),
                "peer": peer.public() if peer else None, "messages": self.history(viewer),
                "documents": documents, "memo": self.memos[viewer].public()}
