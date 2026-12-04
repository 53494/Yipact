"""Per-tab profiles and the lifecycle of two-person meetings."""
import asyncio
from dataclasses import dataclass, field

from backend.core.errors import ApiError
from fastapi import HTTPException

from backend.core.config import LANGUAGES, load_default_provider
from backend.core.schemas import CreateMeeting, JoinMeeting, Language, LLMSettings, ProviderConfig, UseDefault
from backend.document_rag.indexer import DocumentStore
from backend.document_rag.retriever import DocumentRetriever
from backend.session_service.connection_hub import ConnectionHub
from backend.session_service.memo_exporter import export_memo
from backend.session_service.session_manager import SessionManager
from backend.translation_agent.loop import TranslationAgentLoop
from backend.translation_agent.memo_agent import MemoAgent
from backend.translation_agent.side_agent import SideAgent
from .meeting_code import generate_code, normalize_code


@dataclass
class ClientProfile:
    provider: ProviderConfig = field(repr=False)
    language: Language = "zh"
    using_default: bool = True
    active_meeting_code: str | None = None

    def public(self):
        return {"language": self.language, "display_name": "我",
                "llm": self.provider.public(self.using_default)}


class MeetingManager:
    def __init__(self, default_provider: ProviderConfig | None = None):
        self.default = default_provider if default_provider is not None else load_default_provider()
        self.profiles: dict[str, ClientProfile] = {}
        self.store = DocumentStore()
        retriever = DocumentRetriever(self.store)
        self.hub = ConnectionHub()
        self.sessions = SessionManager(self.hub, TranslationAgentLoop(retriever), SideAgent(retriever),
                                       self.provider, self.store.list_documents,
                                       memo_agent=MemoAgent(retriever), memo_exporter=export_memo)
        self.lifecycle = asyncio.Lock()

    def profile(self, client):
        if client not in self.profiles:
            self.profiles[client] = ClientProfile(self.default.model_copy())
        return self.profiles[client]

    def provider(self, client):
        return self.profile(client).provider

    def member(self, code, client):
        code = normalize_code(code)
        room = self.sessions.sessions.get(code)
        if room is None or room.ended:
            raise ApiError(404, "meeting_missing", "会议不存在或已结束。")
        if client not in room.participants:
            raise HTTPException(403, "仅会议成员可以访问。")
        return room

    def bootstrap(self, client):
        profile = self.profile(client)
        room = self.sessions.sessions.get(profile.active_meeting_code)
        return {"client_id": client, "languages": LANGUAGES, "profile": profile.public(),
                "active_meeting": room.info(client) if room and not room.ended else None}

    async def update_client_language(self, client, language):
        async with self.lifecycle:
            profile = self.profile(client)
            if profile.active_meeting_code:
                await self.sessions.update_language(profile.active_meeting_code, client, language)
            profile.language = language
            return profile.public()

    def update_client_llm(self, client, body: LLMSettings | UseDefault):
        profile = self.profile(client)
        if isinstance(body, UseDefault):
            profile.provider = self.default.model_copy()
            profile.using_default = True
        else:
            settings = body.model_dump(exclude_none=True)
            # A saved credential belongs only to its configured endpoint.
            if body.api_key is None and body.base_url == profile.provider.base_url:
                settings["api_key"] = profile.provider.api_key
            profile.provider = ProviderConfig(**settings)
            profile.using_default = False
        return profile.public()

    async def create_meeting(self, client, body: CreateMeeting):
        async with self.lifecycle:
            profile = self.profile(client)
            if profile.active_meeting_code:
                raise ApiError(409, "meeting_active", "请先离开当前会议。")
            code = generate_code(self.sessions.sessions)
            self.store.bind(client, code, body.doc_ids)
            language = body.language or profile.language
            self.sessions.create(code, body.title, client, language)
            profile.language = language
            profile.active_meeting_code = code
            return self.sessions.snapshot(code, client)

    async def join_meeting(self, client, body: JoinMeeting):
        code = normalize_code(body.code)
        async with self.lifecycle:
            profile = self.profile(client)
            room = self.sessions.sessions.get(code)
            if room is None:
                raise ApiError(404, "meeting_missing", "会议不存在或已结束。")
            if client in room.participants:
                return self.sessions.snapshot(code, client)
            if len(room.participants) == 2 or profile.active_meeting_code:
                raise ApiError(409, "meeting_full", "会议已满或你已参加其他会议。")
            language = body.language or profile.language
            await self.sessions.join(code, client, language)
            profile.active_meeting_code = code
            profile.language = language
            return self.sessions.snapshot(code, client)

    async def leave_meeting(self, code, client):
        async with self.lifecycle:
            room = self.member(code, client)
            members = tuple(room.participants)
            await self.sessions.end(room.code)
            for member in members:
                self.profile(member).active_meeting_code = None
            self.store.end_meeting(room.code)
            return {"left": True, "code": room.code}
