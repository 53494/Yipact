"""Ephemeral two-person translation workbench. Run with one Uvicorn worker."""

import asyncio
import secrets
import tomllib
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, SecretStr, field_validator, model_validator

from agent import Provider, SIDE_INTERPRETER, context_messages, data_message, side_answer, translate


app = FastAPI(title="双人翻译工作台", docs_url=None, redoc_url=None)
LANGUAGES = {
    "zh": "简体中文", "zh-Hant": "繁體中文", "yue": "粤语", "en": "英语",
    "ja": "日语", "ko": "韩语", "ar": "阿拉伯语", "fr": "法语", "de": "德语", "es": "西班牙语",
}
Speaker = Literal["A", "B"]
Text = Annotated[str, Field(min_length=1, max_length=16000)]


def uid() -> str:
    return str(uuid4())


class LanguagePair(BaseModel):
    A: str = "zh"
    B: str = "en"

    @model_validator(mode="after")
    def supported(self):
        if self.A not in LANGUAGES or self.B not in LANGUAGES or self.A == self.B:
            raise ValueError("请选择两种不同的支持语言。")
        return self


class RoomOptions(BaseModel):
    languages: LanguagePair = Field(default_factory=LanguagePair)


class Settings(BaseModel):
    base_url: str = Field(max_length=2048)
    model: str = Field(min_length=1, max_length=256)
    api_key: SecretStr | None = None

    @field_validator("base_url")
    @classmethod
    def normalize_url(cls, value: str) -> str:
        url = urlsplit(value.strip())
        if url.scheme not in ("http", "https") or not url.hostname or url.username is not None or url.password is not None or url.query or url.fragment:
            raise ValueError("请输入有效的 HTTP(S) 模型接口地址。")
        if url.port is not None and url.port == 0:
            raise ValueError("请输入有效端口。")
        path = url.path.rstrip("/").removesuffix("/chat/completions")
        return urlunsplit((url.scheme, url.netloc, path, "", ""))

    @field_validator("model")
    @classmethod
    def validate_model(cls, model: str) -> str:
        if not model.strip():
            raise ValueError("请填写模型名称。")
        return model.strip()


class Question(BaseModel):
    text: Text

    @field_validator("text")
    @classmethod
    def nonblank(cls, text: str) -> str:
        if not text.strip():
            raise ValueError("请输入文字。")
        return text.strip()


class Utterance(Question):
    speaker: Speaker
    request_id: UUID


class Selection(BaseModel):
    message_id: str
    view: Literal["original", "translation"]
    viewer: Speaker
    selection: Text
    selection_start: int | None = Field(default=None, ge=0)


@dataclass
class SideChat:
    history: list[dict]
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


@dataclass
class Room:
    languages: LanguagePair
    id: str = field(default_factory=uid)
    title: str = "新会话"
    messages: list[dict] = field(default_factory=list)
    requests: dict[str, tuple[str, str]] = field(default_factory=dict)
    threads: dict[str, SideChat] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def summary(self) -> dict:
        return {"id": self.id, "title": self.title, "languages": self.languages.model_dump(), "message_count": len(self.messages)}

    def document(self) -> dict:
        return {**self.summary(), "messages": self.messages.copy()}

    def append(self, speaker: Speaker, original: str, segments: list[dict], request_id: str | None = None) -> None:
        src, dest = (self.languages.A, self.languages.B) if speaker == "A" else (self.languages.B, self.languages.A)
        self.messages.append({
            "id": uid(), "request_id": request_id, "speaker": speaker, "source_lang": src, "target_lang": dest,
            "original": original, "translation": "".join(segment["text"] for segment in segments),
            "segments": segments, "created_at": datetime.now(UTC).isoformat(),
        })
        if len(self.messages) == 1:
            first_line = original.splitlines()[0]
            self.title = first_line[:24] + ("…" if len(first_line) > 24 else "")


def local_provider() -> Provider:
    try:
        with Path(__file__).with_name("config.local.toml").open("rb") as config:
            options = Settings.model_validate(tomllib.load(config)["provider"])
    except FileNotFoundError:
        return Provider()
    except (ValueError, KeyError):
        raise RuntimeError("请检查 config.local.toml 的 [provider] 配置。") from None
    return Provider(**options.model_dump(exclude_none=True))


@dataclass
class Workspace:
    config: Provider = field(default_factory=local_provider)
    rooms: dict[str, Room] = field(default_factory=dict)
    pending: set[asyncio.Task] = field(default_factory=set)

    def create(self, pair: LanguagePair) -> Room:
        room = Room(pair)
        self.rooms[room.id] = room
        return room

    def room(self, room_id: str) -> Room:
        if room_id not in self.rooms:
            raise HTTPException(404, "当前连接中找不到该会话。")
        return self.rooms[room_id]

    async def run(self, computation):
        task = asyncio.create_task(computation)
        self.pending.add(task)
        try:
            return await task
        except asyncio.CancelledError:
            raise HTTPException(410, "页面连接已关闭，本次工作区已释放。") from None
        finally:
            self.pending.discard(task)


workspaces: dict[str, Workspace] = {}


async def current_workspace(response: Response, authorization: Annotated[str | None, Header()] = None) -> Workspace:
    response.headers["Cache-Control"] = "no-store"
    token = authorization.removeprefix("Bearer ") if authorization and authorization.startswith("Bearer ") else ""
    if token not in workspaces:
        raise HTTPException(401, "连接已失效，请重新连接页面。")
    return workspaces[token]


Session = Annotated[Workspace, Depends(current_workspace)]


@app.exception_handler(RequestValidationError)
async def invalid_request(_, exc: RequestValidationError):
    # Do not reflect raw inputs, especially settings containing an API key.
    error = exc.errors()[0]
    hint = error.get("msg", "").removeprefix("Value error, ")
    return JSONResponse({"detail": hint or "请求参数有误。"}, status_code=422)


@app.websocket("/api/live")
async def lifetime(socket: WebSocket):
    origin = socket.headers.get("origin")
    if origin and urlsplit(origin).netloc.lower() != socket.headers.get("host", "").lower():
        await socket.close(code=1008)
        return
    await socket.accept()
    token = secrets.token_urlsafe(32)
    ws = Workspace()
    room = ws.create(LanguagePair())
    workspaces[token] = ws
    try:
        await socket.send_json({"token": token, "room": room.document(), "config": ws.config.public(), "languages": LANGUAGES})
        while True:
            await socket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        workspaces.pop(token, None)
        for task in tuple(ws.pending):
            task.cancel()
        ws.rooms.clear()
        ws.config = Provider()


@app.put("/api/config")
async def configure(options: Settings, ws: Session):
    key = options.api_key
    if key is None and options.base_url == ws.config.base_url:
        key = ws.config.api_key
    ws.config = Provider(base_url=options.base_url, model=options.model, api_key=key or SecretStr(""))
    return ws.config.public()


@app.get("/api/rooms")
async def rooms(ws: Session):
    return {"rooms": [room.summary() for room in reversed(ws.rooms.values())]}


@app.post("/api/rooms")
async def create_room(options: RoomOptions, ws: Session):
    return ws.create(options.languages).document()


@app.post("/api/rooms/example")
async def example(ws: Session):
    room = ws.create(LanguagePair())
    room.append("A", "我们希望周五前拿到报价。这个时间，你们看方便吗？", [
        {"text": "We’re hoping to get the quote by Friday. ", "note": None},
        {"text": "Would that work for you?", "note": "A polite check on the timing. The speaker is asking whether Friday is feasible, leaving room to suggest another date."},
    ])
    room.append("B", "Friday might be a stretch. Could we get it to you on Monday instead?", [
        {"text": "周五", "note": None},
        {"text": "可能有点赶", "note": "这里的 a stretch 委婉地表达按期完成有难度。对方接着提出周一，说明他们希望协商日期。"},
        {"text": "。我们改到周一把报价发给你们，可以吗？", "note": None},
    ])
    room.append("A", "可以，周一下午之前发过来就好。", [
        {"text": "That works. Please send ", "note": None},
        {"text": "the quote", "note": "The Chinese reply leaves the object unstated. Both speakers have been discussing the quote."},
        {"text": " before Monday afternoon.", "note": None},
    ])
    room.title = "示例 · 商务报价"
    return room.document()


@app.get("/api/rooms/{room_id}")
async def get_room(room_id: str, ws: Session):
    return ws.room(room_id).document()


@app.patch("/api/rooms/{room_id}")
async def set_languages(room_id: str, options: RoomOptions, ws: Session):
    room = ws.room(room_id)
    async with room.lock:
        room.languages = options.languages
        return room.document()


@app.post("/api/rooms/{room_id}/messages")
async def send(room_id: str, utterance: Utterance, ws: Session):
    room = ws.room(room_id)
    async with room.lock:
        request_id = str(utterance.request_id)
        signature = (utterance.speaker, utterance.text)
        if request_id in room.requests:
            if room.requests[request_id] != signature:
                raise HTTPException(409, "该请求编号已用于另一条消息。")
            return room.document()
        pair = room.languages
        src, dest = (pair.A, pair.B) if utterance.speaker == "A" else (pair.B, pair.A)
        segments = await ws.run(translate(ws.config, room.messages, {
            "speaker": utterance.speaker, "source_language": LANGUAGES[src],
            "target_language": LANGUAGES[dest], "original": utterance.text,
        }))
        room.append(*signature, segments, request_id=request_id)
        room.requests[request_id] = signature
        return room.document()


@app.post("/api/rooms/{room_id}/side")
async def open_side(room_id: str, selection: Selection, ws: Session):
    room = ws.room(room_id)
    message = next((m for m in room.messages if m["id"] == selection.message_id), None)
    if message is None:
        raise HTTPException(404, "找不到选区所属的消息。")
    if not selection.selection.strip() or selection.selection not in message[selection.view]:
        raise HTTPException(422, "请在一条消息中选择需要解释的文字。")
    start = selection.selection_start
    if start is not None and not message[selection.view].startswith(selection.selection, start):
        raise HTTPException(422, "选区位置与当前消息不一致，请重新选取。")
    history = [
        {"role": "system", "content": SIDE_INTERPRETER},
        data_message({
            "reader": selection.viewer, "reader_language": LANGUAGES[getattr(room.languages, selection.viewer)],
            "history": context_messages(room.messages), "selected_message": message,
            "selected_view": selection.view, "selection": selection.selection,
            "selection_start_codepoint": start,
            "task": "解释选中内容在本次对话中的意思。",
        }),
    ]
    reply = await ws.run(side_answer(ws.config, history))
    history.append({"role": "assistant", "content": reply})
    side_id = uid()
    room.threads[side_id] = SideChat(history)
    return {"id": side_id, "reply": reply}


@app.post("/api/rooms/{room_id}/side/{side_id}")
async def follow_up(room_id: str, side_id: str, question: Question, ws: Session):
    thread = ws.room(room_id).threads.get(side_id)
    if thread is None:
        raise HTTPException(404, "这段追问已结束。")
    async with thread.lock:
        prompt = {"role": "user", "content": question.text}
        reply = await ws.run(side_answer(ws.config, [*thread.history, prompt]))
        thread.history.extend([prompt, {"role": "assistant", "content": reply}])
        return {"id": side_id, "reply": reply}


@app.delete("/api/rooms/{room_id}/side/{side_id}")
async def close_side(room_id: str, side_id: str, ws: Session):
    ws.room(room_id).threads.pop(side_id, None)
    return {"closed": True}


STATIC = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=STATIC), name="assets")


@app.get("/")
async def index():
    return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-store"})
