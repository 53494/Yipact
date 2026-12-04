import mimetypes
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .control_service.meeting_manager import MeetingManager
from .control_service.routes import router
from .core.config import ROOT
from .core.errors import ApiError
from .core.schemas import ProviderConfig
from .feedback_service.store import FeedbackStore


def create_app(default_provider: ProviderConfig | None = None, *, feedback_store: FeedbackStore | None = None) -> FastAPI:
    meetings = MeetingManager(default_provider)

    @asynccontextmanager
    async def lifespan(app):
        yield
        await meetings.sessions.shutdown()

    app = FastAPI(title="译拍即合 Yipact", lifespan=lifespan)
    app.state.meetings = meetings
    app.state.feedback_store = feedback_store if feedback_store is not None else FeedbackStore()

    @app.middleware("http")
    async def require_client_header(request: Request, call_next):
        if request.url.path.startswith("/api/") and not request.headers.get("X-Client-Id"):
            return JSONResponse({"detail": "缺少 X-Client-Id。"}, status_code=400)
        return await call_next(request)

    @app.exception_handler(ApiError)
    async def api_error(request, exc):
        return JSONResponse({"code": exc.code, "detail": exc.detail}, status_code=exc.status_code)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        # Validation input, error context and rejected field names can contain credentials.
        return JSONResponse({"detail": "请求参数格式无效，请检查输入。"}, status_code=422)

    app.include_router(router)
    frontend = ROOT / "frontend"
    if frontend.is_dir():
        mimetypes.add_type("text/javascript", ".mjs")
        for name in ("styles", "js"):
            app.mount(f"/{name}", StaticFiles(directory=frontend / name, check_dir=False), name=name)

    @app.get("/", include_in_schema=False)
    @app.get("/showcase.html", include_in_schema=False)
    async def showcase():
        return FileResponse(frontend / "showcase.html", media_type="text/html")

    @app.get("/app", include_in_schema=False)
    @app.get("/index.html", include_in_schema=False)
    async def index():
        page = frontend / "index.html"
        if not page.is_file():
            raise HTTPException(404, "前端页面尚未就绪。")
        return FileResponse(page, headers={"Cache-Control": "no-store"})

    return app


app = create_app()
