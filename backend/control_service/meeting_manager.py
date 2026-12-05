"""Per-tab profiles and the lifecycle of two-person meetings."""
import asyncio
from collections import OrderedDict
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field

from backend.core.errors import ApiError
from fastapi import HTTPException

from backend.core.config import LANGUAGES, load_default_provider
from backend.core.schemas import CreateMeeting, JoinMeeting, Language, LLMSettings, ProviderConfig, UseDefault
from backend.document_rag.indexer import DocumentStore
from backend.document_rag.retriever import DocumentRetriever
from backend.session_service.connection_hub import ConnectionHub
from backend.session_service.memo_exporter import export_memo
from backend.session_service.meeting_store import MeetingStore, is_account, load_room, room_data
from backend.session_service.models import now
from backend.session_service.session_manager import SessionManager
from backend.translation_agent.loop import TranslationAgentLoop
from backend.translation_agent.memo_agent import MemoAgent
from backend.translation_agent.meeting_summary import fallback_summary, summarize_meeting
from backend.translation_agent.side_agent import SideAgent
from .meeting_code import generate_code, normalize_code, round_key, split_round


@dataclass
class ClientProfile:
    provider: ProviderConfig = field(repr=False)
    language: Language = "zh"
    using_default: bool = True
    active_meeting_code: str | None = None
    display_name: str = ""

    def public(self):
        return {"language": self.language, "display_name": self.display_name or "我",
                "llm": self.provider.public(self.using_default)}


class MeetingManager:
    def __init__(self, default_provider: ProviderConfig | None = None, *, history_path=None):
        self.default = default_provider if default_provider is not None else load_default_provider()
        self.profiles: dict[str, ClientProfile] = {}
        self.store = DocumentStore()
        retriever = DocumentRetriever(self.store)
        self.hub = ConnectionHub()
        self.sessions = SessionManager(self.hub, TranslationAgentLoop(retriever), SideAgent(retriever),
                                       self.provider, self.store.list_documents,
                                       memo_agent=MemoAgent(retriever), memo_exporter=export_memo)
        self.lifecycle = asyncio.Lock()
        self.archive = MeetingStore(history_path, self.store)
        self.pending_summaries = set()
        self.summary_tasks = {}
        self.replay_cache = OrderedDict()
        self.replay_cache_limit = 4
        self.sessions.on_idle = self.release_room
        self.active_codes = {}
        for room in self.archive.active():
            self.sessions.sessions[room.code] = room
            self.active_codes[split_round(room.code)[0]] = room.code
            for client, member in room.participants.items():
                profile = self.profile(client)
                profile.active_meeting_code = room.code
                profile.language = member.language
                profile.display_name = member.display_name

    def profile(self, client):
        if client not in self.profiles:
            self.profiles[client] = ClientProfile(self.default.model_copy())
        return self.profiles[client]

    def provider(self, client):
        return self.profile(client).provider

    def member(self, code, client, *, round_id=None, live=False, replay=False, require_round=False):
        code = normalize_code(code)
        key = self.active_codes.get(code)
        if replay or (round_id and key != round_key(code, round_id)):
            key = None
        room = self.sessions.sessions.get(key)
        if room is None and not live and is_account(client):
            key = self.archive.archived_key(code, client, round_id)
            if key:
                room = self.sessions.sessions.get(key)
                if room is None:
                    room = self.archive.load(key)
                    self.sessions.sessions[key] = room
                    self.replay_cache[key] = room
        if room is None or (room.ended and (live or not is_account(client))):
            raise ApiError(404, "meeting_missing", "会议不存在或已结束。")
        if client not in room.participants:
            raise HTTPException(403, "仅会议成员可以访问。")
        if require_round and round_id is None and split_round(room.code)[1] > 1:
            raise HTTPException(409, "会议轮次已更新，请重新打开会议。")
        room.ensure_saved()
        if key in self.replay_cache:
            self.replay_cache.move_to_end(key)
        return room

    @contextmanager
    def access(self, code, client, **scope):
        room = self.member(code, client, **scope)
        room.pins += 1
        try:
            yield room
        finally:
            room.pins -= 1
            self.release_room(room)

    def can_release(self, room):
        return (room.ended and not room.pins and not room.tasks and not room.unsaved
                and not room.lock.locked() and not any(code == room.code for code, _ in self.pending_summaries))

    def release_room(self, room):
        if room.code not in self.replay_cache and self.can_release(room):
            self.sessions.sessions.pop(room.code, None)
            self.store.end_meeting(room.code)
        if len(self.replay_cache) > self.replay_cache_limit:
            for code, cached in tuple(self.replay_cache.items()):
                if self.can_release(cached):
                    del self.replay_cache[code]
                    self.sessions.sessions.pop(code, None)
                    self.store.end_meeting(code)
                    if len(self.replay_cache) <= self.replay_cache_limit:
                        break

    def document_room(self, client, doc_id):
        if doc_id in self.store.documents:
            return self.store.owned(client, doc_id).meeting_code
        code = self.archive.document_room(doc_id, client)
        if code:
            return code
        raise HTTPException(404, "找不到文件。")

    def next_code(self):
        return generate_code(self.archive)

    def history(self, client):
        if not is_account(client):
            raise HTTPException(401, "请先登录后查看会议历史。")
        for room in self.sessions.sessions.values():
            if room.unsaved and client in room.participants:
                room.ensure_saved()
        cards = self.archive.history(client)
        for card in cards:
            if (round_key(card["code"], card.get("round_id", 1)), client) in self.pending_summaries:
                card["summary_source"] = "pending"
        return {"meetings": cards}

    def bootstrap(self, client):
        profile = self.profile(client)
        room = self.sessions.sessions.get(profile.active_meeting_code)
        if room:
            room.ensure_saved()
        return {"client_id": client, "languages": LANGUAGES, "profile": profile.public(),
                "active_meeting": room.info(client) if room and not room.ended else None}

    async def update_client_language(self, client, language, *, meeting_code=None, round_id=None):
        async with self.lifecycle:
            profile = self.profile(client)
            scoped = round_key(normalize_code(meeting_code), round_id or 1) if meeting_code else None
            active = profile.active_meeting_code
            if active and (scoped == active or (scoped is None and split_round(active)[1] == 1)):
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
            code = self.next_code()
            self.store.bind(client, code, body.doc_ids)
            language = body.language or profile.language
            room = self.sessions.create(code, body.title, client, language, profile.display_name)
            room.checkpoint = self.archive.save
            try:
                room.save()
            except Exception:
                self.sessions.sessions.pop(code)
                for doc in self.store.for_meeting(code):
                    doc.meeting_code = None
                raise
            profile.language = language
            profile.active_meeting_code = code
            self.active_codes[code] = code
            return self.sessions.snapshot(code, client)

    async def join_meeting(self, client, body: JoinMeeting):
        code = normalize_code(body.code)
        async with self.lifecycle:
            if code not in self.active_codes and is_account(client):
                with self.access(code, client, replay=True) as old:
                    return await self._continue(old, client, body.language)
            return await self._join(self.active_codes.get(code), client, body.language)

    async def _join(self, code, client, language=None):
        profile = self.profile(client)
        room = self.sessions.sessions.get(code)
        if room is None or room.ended:
            raise ApiError(404, "meeting_missing", "会议不存在或已结束。")
        if client in room.participants:
            return self.sessions.snapshot(code, client)
        if room.continued_from and client not in room.reserved:
            raise HTTPException(403, "仅原会议成员可以继续这场会议。")
        if len(room.participants) == 2 or profile.active_meeting_code:
            raise ApiError(409, "meeting_full", "会议已满或你已参加其他会议。")
        language = language or profile.language
        try:
            await self.sessions.join(code, client, language, profile.display_name)
        finally:
            if client in room.participants:
                profile.active_meeting_code = code
                profile.language = language
        return self.sessions.snapshot(code, client)

    async def continue_meeting(self, code, client):
        if not is_account(client):
            raise HTTPException(401, "请先登录后继续历史会议。")
        async with self.lifecycle:
            code = normalize_code(code)
            active_key = self.active_codes.get(code)
            if active_key:
                active = self.sessions.room(active_key)
                if split_round(active_key)[1] == 1:
                    raise HTTPException(409, "本次会议仍在进行中。")
                former = active.participants.get(client) or active.reserved.get(client)
                if former is None:
                    raise HTTPException(403, "仅原会议成员可以继续这场会议。")
                return await self._join(active_key, client, former.language)
            with self.access(code, client, replay=True) as old:
                return await self._continue(old, client)

    async def _continue(self, old, client, language=None):
        if not old.ended:
            raise HTTPException(409, "本次会议仍在进行中。")
        profile = self.profile(client)
        if profile.active_meeting_code:
            raise ApiError(409, "meeting_active", "请先离开当前会议。")
        public_code, previous_round = split_round(old.code)
        new_code = round_key(public_code, previous_round + 1)
        async with old.lock:
            state = deepcopy(room_data(old))
            self.archive.copy_materials(old.code, new_code, state)
        room = load_room(state)
        room.code = new_code
        room.ended, room.ended_at = False, None
        room.started_at, room.continued_from = now(), old.code
        room.previous_message_count = len(room.messages)
        room.summaries = {}
        initiator = room.participants.pop(client)
        initiator.language = language or initiator.language
        initiator.joined_at = room.started_at
        room.reserved.update(room.participants)
        room.participants = {client: initiator}
        room.checkpoint = self.archive.save
        try:
            room.save()
        except Exception:
            self.store.end_meeting(new_code)
            raise
        self.sessions.sessions[new_code] = room
        self.active_codes[public_code] = new_code
        profile.active_meeting_code = new_code
        profile.language = initiator.language
        return self.sessions.snapshot(new_code, client)

    async def leave_meeting(self, code, client, round_id=None):
        async with self.lifecycle:
            with self.access(code, client, round_id=round_id, require_round=True) as room:
                if not room.ended:
                    await self._end(room)
                pending = self.summary_tasks.get(room.code)
        if pending:
            await asyncio.shield(pending)
        return {"left": True, "code": split_round(room.code)[0]}

    async def _end(self, room):
        members = tuple(room.participants)
        readers = [m for m in (*members, *room.reserved) if is_account(m)]
        if not readers:
            readers = [next((m for m in members if self.provider(m).model.strip()), members[0])]
        providers = {}

        def prepare():
            excerpt = fallback_summary(room)
            room.summaries = {m: excerpt for m in readers}
            if excerpt["summary_source"] != "empty":
                providers.update((m, self.provider(m)) for m in readers if self.provider(m).model.strip())
                self.pending_summaries.update((room.code, m) for m in providers)

        try:
            await self.sessions.end(room.code, prepare)
        except Exception:
            self.pending_summaries.difference_update((room.code, m) for m in providers)
            raise
        for member in members:
            self.profile(member).active_meeting_code = None
        self.active_codes.pop(split_round(room.code)[0], None)
        if providers:
            self.summary_tasks[room.code] = asyncio.gather(*(
                self._summarize(room, m, provider) for m, provider in providers.items()))
            self.summary_tasks[room.code].add_done_callback(lambda _: self.summary_tasks.pop(room.code, None))

    async def _summarize(self, room, client, provider):
        try:
            summary = await summarize_meeting(room, room.participants[client], provider)
            async with room.transaction(write=True):
                room.summaries[client] = summary
        finally:
            self.pending_summaries.discard((room.code, client))
            self.release_room(room)

    async def shutdown(self):
        try:
            await self.sessions.shutdown()
            await asyncio.gather(*tuple(self.summary_tasks.values()), return_exceptions=True)
            for room in self.sessions.sessions.values():
                room.ensure_saved()
        finally:
            self.archive.close()
