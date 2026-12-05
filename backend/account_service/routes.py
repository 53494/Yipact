from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from starlette.requests import HTTPConnection

from ..core.errors import ApiError
from .store import CODE_LIFETIME, LONG_SESSION

SESSION_COOKIE = "yipact_session"
SIGNUP_COOKIE = "yipact_signup"
AUTH_PATH = "/api/auth"


def same_origin(connection: HTTPConnection) -> bool:
    if connection.headers.get("sec-fetch-site") == "cross-site":
        return False
    origin = connection.headers.get("origin")
    if origin is None:
        return True
    try:
        source = urlsplit(origin)
        url = connection.url
        scheme = {"ws": "http", "wss": "https"}.get(url.scheme, url.scheme)
        default_port = 443 if scheme == "https" else 80
        return (source.scheme == scheme and source.hostname == url.hostname and
                (source.port or default_port) == (url.port or default_port)
                and source.username is None and not (source.path or source.query or source.fragment))
    except ValueError:
        return False


def current_account(connection: HTTPConnection):
    return connection.app.state.accounts.current(connection.cookies.get(SESSION_COOKIE))


def request_guard(request: Request, response: Response):
    response.headers["Cache-Control"] = "no-store"
    if request.method != "GET" and not same_origin(request):
        raise ApiError(403, "origin_denied", "请从译拍即合页面提交请求。")


router = APIRouter(prefix=AUTH_PATH, tags=["accounts"], dependencies=[Depends(request_guard)])


class Form(BaseModel):
    model_config = ConfigDict(extra="forbid", str_max_length=512)


class Register(Form):
    username: str
    email: str
    password: str


class Login(Form):
    username: str
    password: str
    remember: bool = False


class Email(Form):
    email: str


class Verify(Email):
    code: str


class Reset(Verify):
    password: str


def client_ip(request):
    return request.client.host if request.client else "local"


def cookie(response, request, key, value, max_age=None):
    response.set_cookie(key, value, path=AUTH_PATH if key == SIGNUP_COOKIE else "/",
                        httponly=True, secure=request.url.scheme == "https", samesite="lax", max_age=max_age)


@router.post("/register")
def register(body: Register, request: Request, response: Response):
    signup = request.app.state.accounts.register(body.username, body.email, body.password, client_ip(request))
    cookie(response, request, SIGNUP_COOKIE, signup, CODE_LIFETIME)
    return {"ok": True}


@router.post("/resend-verification")
def resend(body: Email, request: Request, response: Response):
    signup = request.app.state.accounts.resend(body.email, request.cookies.get(SIGNUP_COOKIE, ""), client_ip(request))
    cookie(response, request, SIGNUP_COOKIE, signup, CODE_LIFETIME)
    return {"ok": True}


@router.post("/verify-email")
def verify(body: Verify, request: Request, response: Response):
    user, session = request.app.state.accounts.verify(body.email, body.code, request.cookies.get(SIGNUP_COOKIE),
                                                     request.cookies.get(SESSION_COOKIE), client_ip(request))
    cookie(response, request, SIGNUP_COOKIE, "", 0)
    cookie(response, request, SESSION_COOKIE, session)
    return {"user": user}


@router.post("/login")
def login(body: Login, request: Request, response: Response):
    user, token, verified = request.app.state.accounts.login(body.username, body.password, body.remember,
                                                           request.cookies.get(SESSION_COOKIE), client_ip(request))
    if not verified:
        result = JSONResponse({"code": "email_unverified", "detail": "请完成邮箱验证。", "email": user["email"]},
                              status_code=403, headers={"Cache-Control": "no-store"})
        cookie(result, request, SIGNUP_COOKIE, token, CODE_LIFETIME)
        return result
    cookie(response, request, SIGNUP_COOKIE, "", 0)
    cookie(response, request, SESSION_COOKIE, token, LONG_SESSION if body.remember else None)
    return {"user": user}


@router.get("/me")
def me(request: Request, response: Response):
    user = current_account(request)
    if user is None and request.cookies.get(SESSION_COOKIE):
        cookie(response, request, SESSION_COOKIE, "", 0)
    return {"user": user}


@router.post("/logout")
def logout(request: Request, response: Response):
    request.app.state.accounts.logout(request.cookies.get(SESSION_COOKIE))
    cookie(response, request, SESSION_COOKIE, "", 0)
    cookie(response, request, SIGNUP_COOKIE, "", 0)
    return {"ok": True}


@router.post("/forgot-password")
def forgot(body: Email, request: Request):
    request.app.state.accounts.forgot(body.email, client_ip(request))
    return {"ok": True}


@router.post("/reset-password")
def reset(body: Reset, request: Request):
    request.app.state.accounts.reset(body.email, body.code, body.password, client_ip(request))
    return {"ok": True}
