import argparse

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse


def public_redirect() -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.api_route("/{path:path}", methods=["GET", "HEAD"])
    async def redirect(request: Request, path: str):
        target = "https://yipact.starseek.me" + request.scope["raw_path"].decode("ascii")
        query = request.scope["query_string"].decode("ascii")
        return RedirectResponse(target + ("?" + query if query else ""), status_code=307)

    return app

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="译拍即合 Yipact")
    parser.add_argument("--local", action="store_true", help="在本机运行完整应用")
    args = parser.parse_args()
    uvicorn.run("backend.main:app" if args.local else public_redirect(), host="127.0.0.1", port=8765)
