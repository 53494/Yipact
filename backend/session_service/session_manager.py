"""Session lifecycle and audience-specific delivery. Agents are injected by the application."""

import asyncio
from uuid import uuid4

from backend.core.errors import ApiError
from fastapi import HTTPException

from backend.control_service.meeting_code import format_code
from .models import ActiveSession, CanonicalMessage, MemoState, ParticipantState, SideThread, TranslationView


class SessionManager:
    def __init__(self, hub, translation_agent, side_agent, get_provider, get_documents, memo_agent, memo_exporter):
        self.hub = hub
        self.agent = translation_agent
        self.side_agent = side_agent
        self.memo_agent = memo_agent
        self.memo_exporter = memo_exporter
        self.get_provider = get_provider
        self.get_documents = get_documents
        self.sessions: dict[str, ActiveSession] = {}

    def create(self, code, title, host_id, language):
        if code in self.sessions:
            raise HTTPException(409, "会议码已被占用。")
        host = ParticipantState(host_id, "host", language)
        room = ActiveSession(code, format_code(code), title, {host_id: host})
        room.memos[host_id] = MemoState()
        self.sessions[code] = room
        return room

    def room(self, code, client_id=None):
        room = self.sessions.get(code)
        if room is None or room.ended:
            raise ApiError(404, "meeting_missing", "找不到会议。")
        if client_id is not None and client_id not in room.participants:
            raise HTTPException(403, "你不是本会议的成员。")
        return room

    def snapshot(self, code, client_id):
        return self.room(code, client_id).project_snapshot(client_id, self.get_documents(code))

    async def notify_peer(self, room, client_id, event="meeting.peer_status"):
        peer = room.peer(client_id)
        if peer:
            await self.hub.send_to(room.code, peer.client_id, event,
                                   {"peer": room.participants[client_id].public(), "status": "active"})

    async def join(self, code, guest_id, language):
        room = self.room(code)
        async with room.transaction():
            if guest_id not in room.participants:
                if len(room.participants) >= 2:
                    raise ApiError(409, "meeting_full", "会议已满。")
                guest = ParticipantState(guest_id, "guest", language)
                room.participants[guest_id] = guest
                room.memos[guest_id] = MemoState()
                for msg in room.messages.values():
                    if not room.views[msg.id]:
                        self.schedule(room, msg, guest)
                await self.notify_peer(room, guest_id, "meeting.peer_joined")
            return self.snapshot(code, guest_id)

    async def update_language(self, code, client_id, language):
        room = self.room(code, client_id)
        async with room.transaction():
            room.participants[client_id].language = language
            await self.notify_peer(room, client_id)

    async def set_online(self, code, client_id, online):
        room = self.room(code, client_id)
        async with room.transaction():
            room.participants[client_id].online = online
            await self.notify_peer(room, client_id)

    async def attach(self, code, client_id, socket):
        room = self.room(code, client_id)
        async with room.transaction():
            await self.hub.connect(code, client_id, socket)
            room.participants[client_id].online = True
            await self.hub.send_to(code, client_id, "session.snapshot", self.snapshot(code, client_id))
            await self.notify_peer(room, client_id)

    async def detach(self, code, client_id, socket):
        room = self.sessions.get(code)
        if room:
            async with room.lock:
                if await self.hub.disconnect(code, client_id, socket):
                    room.participants[client_id].online = False
                    await self.notify_peer(room, client_id)

    async def ping(self, code, client_id, socket):
        room = self.sessions.get(code)
        if room:
            async with room.lock:
                if self.hub.sockets.get((code, client_id)) is socket:
                    await self.hub.send_to(code, client_id, "pong", {})

    async def end(self, code):
        room = self.room(code)
        async with room.transaction():
            room.ended = True
            del self.sessions[code]
            tasks = list(room.tasks)
            for task in tasks:
                task.cancel()
            await self.hub.broadcast(code, "meeting.ended", {"code": code})
            await self.hub.end(code)
        await asyncio.gather(*tasks, return_exceptions=True)

    async def shutdown(self):
        for code in list(self.sessions):
            await self.end(code)

    async def publish_message(self, room, msg, event):
        for viewer in room.participants:
            await self.hub.send_to(room.code, viewer, event, {"message": room.project_message(msg, viewer)})

    def schedule(self, room, msg, recipient):
        # The task waits for the transaction publishing message.created before reading history.
        view = TranslationView(recipient.language)
        room.views[msg.id][recipient.client_id] = view
        provider = self.get_provider(recipient.client_id)
        task = asyncio.create_task(self.translate(room, msg, recipient, view, provider))
        room.tasks.add(task)
        task.add_done_callback(room.tasks.discard)

    async def translate(self, room, msg, recipient, view, provider):
        async with recipient.translation_lock:
            async with room.transaction():
                history = room.history(recipient.client_id, before=msg.id)
                current = room.project_message(msg, recipient.client_id)
            try:
                result = await self.agent.translate(provider=provider, meeting_code=room.code,
                                                    history=history, current=current, target_lang=view.target_lang)
            except HTTPException as exc:
                error = exc.detail
            except Exception:
                error = "翻译失败，请稍后重试。"
            else:
                error = None
            async with room.transaction():
                if error is None:
                    view.translation, view.segments = result.translation, result.segments
                    view.refs, view.tool_trace = result.refs, result.tool_trace
                    view.insights = result.insights
                    view.status = "ready"
                    event = "message.translated"
                else:
                    view.status, view.error = "failed", error
                    event = "message.translation_failed"
                await self.publish_message(room, msg, event)

    async def send_message(self, code, client_id, text, request_id):
        room = self.room(code, client_id)
        async with room.transaction():
            request_id = str(request_id)
            key = (client_id, request_id)
            if key in room.requests:
                msg = room.message(room.requests[key])
                if msg.original != text:
                    raise HTTPException(409, "该请求编号已用于另一条消息。")
                return room.project_message(msg, client_id)
            sender = room.participants[client_id]
            msg = CanonicalMessage(request_id, client_id, sender.role, sender.language, text)
            room.requests[key] = msg.id
            room.messages[msg.id] = msg
            room.views[msg.id] = {}
            peer = room.peer(client_id)
            if peer:
                self.schedule(room, msg, peer)
            await self.publish_message(room, msg, "message.created")
            return room.project_message(msg, client_id)

    async def retry_translation(self, code, client_id, message_id):
        room = self.room(code, client_id)
        async with room.transaction():
            msg = room.message(message_id)
            peer = room.peer(msg.sender_client_id)
            if peer and room.views[msg.id][peer.client_id].status == "failed":
                self.schedule(room, msg, peer)
                await self.publish_message(room, msg, "message.created")
            return room.project_message(msg, client_id)

    async def answer(self, room, client_id, thread, turns):
        return await self.side_agent.answer(
            provider=self.get_provider(client_id), meeting_code=room.code, history=thread.history,
            language=room.participants[client_id].language, message=thread.message,
            selection=thread.selection, view=thread.view, thread=turns,
        )

    async def open_side(self, code, client_id, message_id, view, selection, selection_start=None):
        room = self.room(code, client_id)
        async with room.transaction():
            message = room.project_message(room.message(message_id), client_id)
            selected_text = message[view]
            if (not selection.strip() or selection not in selected_text
                    or (selection_start is not None and not selected_text.startswith(selection, selection_start))):
                raise HTTPException(422, "选区与当前消息不一致，请重新选择。")
            thread = SideThread(room.history(client_id), message, selection, view)
        reply = await self.answer(room, client_id, thread, [])
        async with room.transaction():
            side_id = str(uuid4())
            thread.turns.append({"role": "assistant", "content": reply})
            room.side_threads.setdefault(client_id, {})[side_id] = thread
            return {"side_id": side_id, "reply": reply}

    @staticmethod
    def thread(room, client_id, side_id):
        thread = room.side_threads.get(client_id, {}).get(side_id)
        if not thread:
            raise HTTPException(404, "找不到这段追问。")
        return thread

    async def follow_up_side(self, code, client_id, side_id, text):
        room = self.room(code, client_id)
        thread = self.thread(room, client_id, side_id)
        async with thread.lock:
            async with room.transaction():
                self.thread(room, client_id, side_id)
            prompt = {"role": "user", "content": text}
            reply = await self.answer(room, client_id, thread, [*thread.turns, prompt])
            async with room.transaction():
                self.thread(room, client_id, side_id)
                thread.turns.extend([prompt, {"role": "assistant", "content": reply}])
                return {"side_id": side_id, "reply": reply}

    async def close_side(self, code, client_id, side_id):
        room = self.room(code, client_id)
        async with room.transaction():
            self.thread(room, client_id, side_id)
            del room.side_threads[client_id][side_id]
            return {"closed": True}

    def get_memo(self, code, client_id):
        return self.room(code, client_id).memos[client_id].public()

    @staticmethod
    def sync_memo(room, client_id, content):
        memo = room.memos[client_id]
        if content is not None and content != memo.content:
            memo = room.memos[client_id] = MemoState(content)
        return memo

    async def update_memo(self, code, client_id, content):
        room = self.room(code, client_id)
        async with room.transaction():
            return self.sync_memo(room, client_id, content).public()

    async def ai_assist_memo(self, code, client_id, body):
        room = self.room(code, client_id)
        async with room.transaction():
            draft = self.sync_memo(room, client_id, body.current_content)
            history = room.history(client_id)
            language = room.participants[client_id].language
            provider = self.get_provider(client_id)
        addition = await self.memo_agent.assist(
            provider=provider, meeting_code=code, history=history, language=language,
            current_content=draft.content, instruction=body.instruction,
        )
        async with room.transaction():
            if room.memos[client_id] is not draft:
                raise HTTPException(409, "整理期间备忘录已更新，请基于最新内容重新整理。")
            # Keep the user's Markdown byte-for-byte even if the provider omits it.
            previous = draft.content.strip("\r\n")
            new_text = addition.strip("\r\n")
            if previous and new_text.startswith((previous + "\n", previous + "\r\n")):
                new_text = new_text[len(previous):].lstrip("\r\n")
            if not new_text.strip() or new_text in draft.content:
                return draft.public()
            separator = "\n\n"
            if not draft.content or draft.content.endswith("\n\n"):
                separator = ""
            elif draft.content.endswith("\n"):
                separator = "\n"
            content = draft.content + separator + new_text
            if len(content) > 100_000:
                raise HTTPException(422, "追加后的备忘录超过十万字，请精简后重试。")
            return self.sync_memo(room, client_id, content).public()

    async def export_memo(self, code, client_id, body):
        room = self.room(code, client_id)
        async with room.transaction():
            memo = self.sync_memo(room, client_id, body.content)
        return await asyncio.to_thread(self.memo_exporter, memo.content, body.format)
