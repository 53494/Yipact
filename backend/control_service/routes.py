"""REST and WebSocket adapters for the meeting and session services."""
from pathlib import PureWindowsPath
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import Response

from backend.core import schemas as wire
from backend.document_rag.parser import MAX_BYTES
from backend.document_rag.viewer import build_document_view
from .meeting_manager import MeetingManager

router = APIRouter()


async def client_id(x_client_id: Annotated[str | None, Header()] = None) -> str:
    try:
        return str(UUID(x_client_id or ""))
    except ValueError:
        raise HTTPException(400, "请提供有效的 X-Client-Id。") from None


async def manager(request: Request) -> MeetingManager:
    return request.app.state.meetings


Client = Annotated[str, Depends(client_id)]
Manager = Annotated[MeetingManager, Depends(manager)]


async def membership(code: str, client: Client, service: Manager) -> str:
    return service.member(code, client).code


Meeting = Annotated[str, Depends(membership)]


@router.get("/api/bootstrap", response_model=wire.Bootstrap)
async def bootstrap(client: Client, service: Manager):
    return service.bootstrap(client)


@router.put("/api/client/language", response_model=wire.Profile)
async def language(body: wire.LanguageUpdate, client: Client, service: Manager):
    return await service.update_client_language(client, body.language)


@router.put("/api/client/llm", response_model=wire.Profile)
async def llm(body: wire.LLMSettings | wire.UseDefault, client: Client, service: Manager):
    return service.update_client_llm(client, body)


@router.post("/api/documents/upload", response_model=wire.DocumentInfo)
async def upload(file: Annotated[UploadFile, File()], client: Client, service: Manager,
                 meeting_code: Annotated[str | None, Form()] = None):
    room = service.member(meeting_code, client) if meeting_code else None
    data = await file.read(MAX_BYTES + 1)
    doc = await service.store.prepare(client, file.filename or "", data, service.provider(client))
    if room is None:
        return service.store.save(doc)
    # Parsing and summarization can outlive the original meeting.
    async with room.transaction():
        info = service.store.save(doc, room.code)
        await service.hub.broadcast(room.code, "document.added", {"document": info})
        return info


@router.delete("/api/documents/{doc_id}")
async def delete_document(doc_id: str, client: Client, service: Manager):
    meeting_code = service.store.owned(client, doc_id).meeting_code
    if meeting_code:
        room = service.member(meeting_code, client)
        async with room.transaction():
            service.store.delete(client, doc_id)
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


@router.get("/api/meetings/{code}", response_model=wire.Snapshot)
async def snapshot(meeting: Meeting, client: Client, service: Manager):
    return service.sessions.snapshot(meeting, client)


@router.post("/api/meetings/{code}/leave")
async def leave(code: str, client: Client, service: Manager):
    return await service.leave_meeting(code, client)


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
        client = str(UUID(client_id))
        meeting = service.member(code, client).code
        await service.sessions.attach(meeting, client, ws)
    except (ValueError, HTTPException) as exc:
        status = 4404 if isinstance(exc, HTTPException) and exc.status_code == 404 else 4403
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
