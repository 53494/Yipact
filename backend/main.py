import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.requests import HTTPConnection

from .account_service import AccountService, SESSION_COOKIE, current_account, router as account_router, same_origin
from .control_service.meeting_manager import MeetingManager
from .control_service.routes import router
from .core.config import ROOT
from .core.errors import ApiError
from .core.schemas import ProviderConfig
from .feedback_service.store import FeedbackStore


class FrontendAssets(StaticFiles):
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if path.endswith((".js", ".mjs", ".css")):
            # These URLs stay the same when the application changes. Keep ETag/304 reuse.
            response.headers["Cache-Control"] = "no-cache"
        return response


class AccountSocketMiddleware:
    """Revalidate the handshake cookie before delivering private live events."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "websocket":
            return await self.app(scope, receive, send)
        connection = HTTPConnection(scope)
        if not connection.cookies.get(SESSION_COOKIE):
            return await self.app(scope, receive, send)

        revoked = False

        async def authenticated_send(message):
            nonlocal revoked
            if revoked:
                return
            if message["type"] in {"websocket.accept", "websocket.send"} and not current_account(connection):
                revoked = True
                await send({"type": "websocket.close", "code": 4401})
                return
            await send(message)

        await self.app(scope, receive, authenticated_send)


def create_app(default_provider: ProviderConfig | None = None, *, feedback_store: FeedbackStore | None = None,
               account_service: AccountService | None = None,
               history_path: Path | None = ROOT / "data" / "meetings.sqlite3") -> FastAPI:
    meetings = MeetingManager(default_provider, history_path=history_path)

    @asynccontextmanager
    async def lifespan(app):
        try:
            yield
        finally:
            await meetings.shutdown()

    app = FastAPI(title="译拍即合 Yipact", lifespan=lifespan)
    app.state.accounts = account_service if account_service is not None else AccountService()
    app.state.meetings = meetings
    app.state.feedback_store = feedback_store if feedback_store is not None else FeedbackStore()

    @app.middleware("http")
    async def protect_api(request: Request, call_next):
        if not request.url.path.startswith("/api/"):
            return await call_next(request)
        if not request.url.path.startswith("/api/auth/"):
            if not request.headers.get("X-Client-Id"):
                return JSONResponse({"detail": "缺少 X-Client-Id。"}, status_code=400)
            if request.method not in {"GET", "HEAD", "OPTIONS"} and not same_origin(request):
                return JSONResponse({"code": "origin_denied", "detail": "请从译拍即合页面提交请求。"}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.exception_handler(ApiError)
    async def api_error(request, exc):
        response = JSONResponse({"code": exc.code, "detail": exc.detail}, status_code=exc.status_code)
        if exc.code == "session_expired":
            response.delete_cookie(SESSION_COOKIE, secure=request.url.scheme == "https", httponly=True)
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        # Validation input, error context and rejected field names can contain credentials.
        return JSONResponse({"detail": "请求参数格式无效，请检查输入。"}, status_code=422)

    app.add_middleware(AccountSocketMiddleware)
    app.include_router(account_router)
    app.include_router(router)
    frontend = ROOT / "frontend"
    if frontend.is_dir():
        mimetypes.add_type("text/javascript", ".mjs")
        for name in ("styles", "js"):
            app.mount(f"/{name}", FrontendAssets(directory=frontend / name, check_dir=False), name=name)

    @app.get("/", include_in_schema=False)
    @app.get("/showcase.html", include_in_schema=False)
    async def showcase():
        return FileResponse(frontend / "showcase.html", media_type="text/html")

    @app.get("/app", include_in_schema=False)
    @app.get("/app/", include_in_schema=False)
    @app.get("/index.html", include_in_schema=False)
    async def index():
        page = frontend / "index.html"
        if not page.is_file():
            raise HTTPException(404, "前端页面尚未就绪。")
        return FileResponse(page, headers={"Cache-Control": "no-store"})

    return app


app = create_app()
