"""REST and WebSocket adapters for the meeting and session services."""
from contextlib import nullcontext
from pathlib import PureWindowsPath
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import Response

from backend.account_service import SESSION_COOKIE, current_account, same_origin
from backend.core import schemas as wire
from backend.core.errors import ApiError
from backend.document_rag.parser import MAX_BYTES
from backend.document_rag.viewer import build_document_view
from .meeting_manager import MeetingManager
from .meeting_code import normalize_code, split_round

router = APIRouter()


def principal(connection, tab_id):
    account = current_account(connection)
    if account:
        client = "account:" + account["id"]
        connection.app.state.meetings.profile(client).display_name = account["username"]
        return client
    if connection.cookies.get(SESSION_COOKIE):
        raise ApiError(401, "session_expired", "登录已过期，请重新登录。")
    try:
        return str(UUID(tab_id or ""))
    except ValueError:
        raise HTTPException(400, "请提供有效的 X-Client-Id。") from None


async def client_id(request: Request, x_client_id: Annotated[str | None, Header()] = None) -> str:
    return principal(request, x_client_id)


async def manager(request: Request) -> MeetingManager:
    return request.app.state.meetings


Client = Annotated[str, Depends(client_id)]
Manager = Annotated[MeetingManager, Depends(manager)]


def read_round(connection):
    header = connection.headers.get("x-meeting-round")
    query = connection.query_params.get("round_id")
    if header is not None and query is not None and header != query:
        raise HTTPException(422, "会议轮次参数不一致。")
    value = header if header is not None else query
    if value is None:
        return None
    if not value.isascii() or not value.isdecimal() or len(value) > 9 or int(value) < 1:
        raise HTTPException(422, "会议轮次无效。")
    return int(value)


async def selected_round(request: Request):
    return read_round(request)


Round = Annotated[int | None, Depends(selected_round)]


async def membership(code: str, client: Client, service: Manager, request: Request, round_id: Round):
    with service.access(code, client, round_id=round_id, require_round=request.method not in ("GET", "HEAD")) as room:
        yield room.code


Meeting = Annotated[str, Depends(membership)]


@router.get("/api/bootstrap", response_model=wire.Bootstrap)
async def bootstrap(client: Client, service: Manager):
    return service.bootstrap(client)


@router.put("/api/client/language", response_model=wire.Profile)
async def language(body: wire.LanguageUpdate, client: Client, service: Manager, round_id: Round, meeting_code: str | None = None):
    return await service.update_client_language(client, body.language, meeting_code=meeting_code, round_id=round_id)


@router.put("/api/client/llm", response_model=wire.Profile)
async def llm(body: wire.LLMSettings | wire.UseDefault, client: Client, service: Manager):
    return service.update_client_llm(client, body)


@router.post("/api/documents/upload", response_model=wire.DocumentInfo)
async def upload(file: Annotated[UploadFile, File()], client: Client, service: Manager, round_id: Round,
                 meeting_code: Annotated[str | None, Form()] = None):
    access = service.access(meeting_code, client, round_id=round_id, require_round=True) if meeting_code else nullcontext(None)
    with access as room:
        data = await file.read(MAX_BYTES + 1)
        doc = await service.store.prepare(client, file.filename or "", data, service.provider(client))
        if room is None:
            return service.store.save(doc)
        async with room.transaction():
            info = service.store.save(doc, room.code)
            try:
                room.save()
            except Exception:
                service.store.delete(client, doc.info.doc_id)
                raise
            await service.hub.broadcast(room.code, "document.added", {"document": info})
            return info


@router.delete("/api/documents/{doc_id}")
async def delete_document(doc_id: str, client: Client, service: Manager, round_id: Round, meeting_code: str | None = None):
    doc_room = service.document_room(client, doc_id)
    if doc_room:
        public_code, doc_round = split_round(doc_room)
        if (meeting_code and normalize_code(meeting_code) != public_code) or (round_id and round_id != doc_round):
            raise HTTPException(409, "文件属于另一场会议或轮次。")
        if round_id is None and doc_round > 1:
            raise HTTPException(409, "请重新打开会议资料。")
        with service.access(public_code, client, round_id=doc_round) as room:
            async with room.transaction():
                doc = service.store.owned(client, doc_id)
                service.store.delete(client, doc_id)
                try:
                    room.save()
                except Exception:
                    service.store.save(doc, room.code)
                    raise
                await service.hub.broadcast(room.code, "document.removed", {"doc_id": doc_id})
    else:
        service.store.delete(client, doc_id)
    return {"doc_id": doc_id, "deleted": True}


@router.get("/api/meetings/{code}/documents", response_model=wire.Documents)
async def documents(meeting: Meeting, service: Manager):
    return {"documents": service.store.list_documents(meeting)}


@router.get("/api/meetings/{code}/documents/{doc_id}/content", response_model=wire.DocumentView)
async def document_content(doc_id: str, meeting: Meeting, service: Manager):
    return build_document_view(service.store.get_meeting_document(meeting, doc_id))


@router.get("/api/meetings/{code}/documents/{doc_id}/original", response_class=Response)
async def document_original(doc_id: str, meeting: Meeting, service: Manager):
    doc = service.store.get_meeting_document(meeting, doc_id)
    types = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
             "txt": "text/plain", "md": "text/markdown", "csv": "text/csv", "json": "application/json"}
    return Response(doc.original, headers={
        "Content-Type": types[doc.file_type], "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(doc.info.filename, safe='')}",
    })


@router.post("/api/meetings", response_model=wire.Snapshot)
async def create(body: wire.CreateMeeting, client: Client, service: Manager):
    return await service.create_meeting(client, body)


@router.post("/api/meetings/join", response_model=wire.Snapshot)
async def join(body: wire.JoinMeeting, client: Client, service: Manager):
    return await service.join_meeting(client, body)


@router.get("/api/meetings/history")
async def history(client: Client, service: Manager):
    return service.history(client)


@router.post("/api/meetings/{code}/continue", response_model=wire.Snapshot)
async def continue_meeting(code: str, client: Client, service: Manager):
    return await service.continue_meeting(code, client)


@router.get("/api/meetings/{code}/replay", response_model=wire.Snapshot)
async def replay(code: str, client: Client, service: Manager, round_id: Round):
    with service.access(code, client, replay=True, round_id=round_id) as room:
        return service.sessions.snapshot(room.code, client)


@router.get("/api/meetings/{code}", response_model=wire.Snapshot)
async def snapshot(meeting: Meeting, client: Client, service: Manager):
    return service.sessions.snapshot(meeting, client)


@router.post("/api/meetings/{code}/leave")
async def leave(code: str, client: Client, service: Manager, round_id: Round):
    return await service.leave_meeting(code, client, round_id)


@router.post("/api/sessions/{code}/messages", response_model=wire.MessageResponse)
async def message(meeting: Meeting, body: wire.Utterance, client: Client, service: Manager):
    result = await service.sessions.send_message(meeting, client, body.text, str(body.request_id))
    return {"message": result}


@router.post("/api/sessions/{code}/messages/{message_id}/retry", response_model=wire.MessageResponse)
async def retry(meeting: Meeting, message_id: str, client: Client, service: Manager):
    result = await service.sessions.retry_translation(meeting, client, message_id)
    return {"message": result}


@router.post("/api/sessions/{code}/side", response_model=wire.SideReply)
async def side(meeting: Meeting, body: wire.Selection, client: Client, service: Manager):
    return await service.sessions.open_side(meeting, client, body.message_id, body.view,
                                            body.selection, body.selection_start)


@router.post("/api/sessions/{code}/side/{side_id}", response_model=wire.SideReply)
async def follow_up(meeting: Meeting, side_id: str, body: wire.Question, client: Client, service: Manager):
    return await service.sessions.follow_up_side(meeting, client, side_id, body.text)


@router.delete("/api/sessions/{code}/side/{side_id}")
async def close_side(meeting: Meeting, side_id: str, client: Client, service: Manager):
    return await service.sessions.close_side(meeting, client, side_id)


@router.get("/api/sessions/{code}/memo", response_model=wire.MemoData)
async def get_memo(meeting: Meeting, client: Client, service: Manager):
    return service.sessions.get_memo(meeting, client)


@router.put("/api/sessions/{code}/memo", response_model=wire.MemoData)
async def update_memo(body: wire.MemoUpdate, meeting: Meeting, client: Client, service: Manager):
    return await service.sessions.update_memo(meeting, client, body.content)


@router.post("/api/sessions/{code}/memo/ai-assist", response_model=wire.MemoData)
async def assist_memo(body: wire.MemoAssistRequest, meeting: Meeting, client: Client, service: Manager):
    return await service.sessions.ai_assist_memo(meeting, client, body)


EXPORT_TYPES = {"txt": "text/plain; charset=utf-8",
                "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "pdf": "application/pdf"}


@router.post("/api/sessions/{code}/memo/export", response_class=Response)
async def export_memo(body: wire.MemoExportRequest, meeting: Meeting, client: Client, service: Manager):
    data = await service.sessions.export_memo(meeting, client, body)
    base = PureWindowsPath(body.filename or "memo").name.strip(". ") or "memo"
    filename = quote(f"{base}.{body.format}", safe="")
    disposition = f"""attachment; filename="memo.{body.format}"; filename*=UTF-8''{filename}"""
    return Response(data, media_type=EXPORT_TYPES[body.format], headers={"Content-Disposition": disposition})


@router.post("/api/feedback", status_code=201, response_model=wire.FeedbackReceipt)
def feedback(body: wire.FeedbackCreate, request: Request, client: Client):
    try:
        return request.app.state.feedback_store.append(client, body)
    except ValueError:
        raise HTTPException(422, "反馈内容含有无效字符或数值。") from None
    except OSError:
        raise HTTPException(503, "反馈暂时无法保存，请稍后重试。") from None


@router.websocket("/ws/sessions/{code}")
async def socket(ws: WebSocket, code: str, client_id: str = ""):
    service = ws.app.state.meetings
    try:
        if not same_origin(ws):
            raise HTTPException(403, "WebSocket 来源无效。")
        client = principal(ws, client_id)
        meeting = service.member(code, client, live=True, round_id=read_round(ws), require_round=True).code
        await service.sessions.attach(meeting, client, ws)
    except (ValueError, HTTPException) as exc:
        status = {401: 4401, 404: 4404}.get(getattr(exc, "status_code", None), 4403)
        await ws.close(code=status)
        return
    try:
        while True:
            packet = await ws.receive_json()
            if isinstance(packet, dict) and packet.get("type") == "ping":
                await service.sessions.ping(meeting, client, ws)
    except WebSocketDisconnect:
        pass
    except (ValueError, KeyError):
        await ws.close(code=1003)
    finally:
        await service.sessions.detach(meeting, client, ws)
