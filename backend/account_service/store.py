import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from ..core.config import ROOT
from ..core.errors import ApiError
from .mail import SmtpMailer


CODE_LIFETIME = 600
SHORT_SESSION = 12 * 3600
LONG_SESSION = 30 * 86400
_hash_slots = threading.BoundedSemaphore(4)


def username_parts(value):
    name = unicodedata.normalize("NFKC", value.strip())
    if not re.fullmatch(r"[\w.-]{2,32}", name):
        raise ApiError(422, "invalid_username", "用户名须为 2 至 32 个字母、数字、下划线、点或连字符。")
    return name, name.casefold()


def email_address(value):
    address = value.strip().lower()
    local, sep, domain = address.rpartition("@")
    if (len(address) > 254 or not sep or len(local) > 64 or local.startswith(".")
            or local.endswith(".") or ".." in local
            or not re.fullmatch(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]+", local)
            or "." not in domain or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part)
                                         for part in domain.split("."))):
        raise ApiError(422, "invalid_email", "请输入有效的电子邮箱地址。")
    return address


def check_password(value):
    if not 8 <= len(value) <= 128:
        raise ApiError(422, "invalid_password", "密码长度须为 8 至 128 个字符。")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def secret_hash(value, salt=None):
    salt = salt or secrets.token_hex(16)
    # Each scrypt calculation uses 32 MiB. Bound concurrent memory use per worker.
    with _hash_slots:
        key = hashlib.scrypt(value.encode(), salt=bytes.fromhex(salt), n=32768, r=8, p=1, maxmem=64 << 20)
    return salt + ":" + key.hex()


def matches(value, encoded):
    return hmac.compare_digest(secret_hash(value, encoded.split(":")[0]), encoded)


def public_user(row):
    return {key: row[key] for key in ("id", "username", "email")}


def conflict():
    return ApiError(409, "account_exists", "用户名或邮箱已注册。")


def invalid_code():
    return ApiError(400, "invalid_code", "验证码错误、已失效或已达到尝试次数上限。")


def missing_signup():
    return ApiError(400, "verification_required", "请在当前浏览器重新登录或注册后验证。")


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS challenges (
    token TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL,
    username TEXT, name_key TEXT, password_hash TEXT, code_hash TEXT NOT NULL,
    expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS challenge_address ON challenges(email,kind);
CREATE INDEX IF NOT EXISTS challenge_name ON challenges(name_key);
CREATE TABLE IF NOT EXISTS limits (
    bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, count INTEGER NOT NULL
);
"""


class AccountService:
    def __init__(self, path=None, mailer=None, clock=time.time):
        self.path = Path(path or os.getenv("YIPACT_ACCOUNT_DB") or ROOT / "data" / "accounts.sqlite3")
        self.mailer = mailer if mailer is not None else SmtpMailer()
        self.clock = clock
        self._ready = False
        self._init_lock = threading.Lock()

    def _connection(self):
        if not self._ready:
            with self._init_lock:
                if not self._ready:
                    self.path.parent.mkdir(parents=True, exist_ok=True)
                    with closing(sqlite3.connect(self.path, timeout=10)) as conn:
                        conn.execute("PRAGMA journal_mode=WAL")
                        conn.executescript(SCHEMA)
                    self._ready = True
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    @contextmanager
    def _write(self):
        with closing(self._connection()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    def limit(self, *rules):
        now = int(self.clock())
        with self._write() as db:
            db.execute("DELETE FROM limits WHERE expires <= ?", (now,))
            db.execute("DELETE FROM challenges WHERE expires <= ?", (now,))
            db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
            for key, seconds, maximum in rules:
                bucket = digest(key)
                db.execute("""INSERT INTO limits VALUES (?, ?, 1)
                              ON CONFLICT(bucket) DO UPDATE SET count=count+1""", (bucket, now + seconds))
                if db.execute("SELECT count FROM limits WHERE bucket=?", (bucket,)).fetchone()[0] > maximum:
                    raise ApiError(429, "rate_limited", "请求过于频繁，请稍后再试。")

    def mail_limit(self, email, ip):
        self.limit(("mail-ip:" + ip, 600, 24), ("mail-minute:" + email, 60, 1), ("mail-hour:" + email, 3600, 6))
        if isinstance(self.mailer, SmtpMailer):
            self.mailer.check_ready()

    def _insert_challenge(self, kind, email, username=None, name_key=None, password_hash=None):
        code = f"{secrets.randbelow(1000000):06d}"
        cookie = secrets.token_urlsafe(32)
        token = digest(cookie)
        encoded = secret_hash(code)
        with self._write() as db:
            db.execute("""INSERT INTO challenges(token,kind,email,username,name_key,password_hash,code_hash,expires)
                          VALUES (?,?,?,?,?,?,?,?)""",
                       (token, kind, email, username, name_key, password_hash, encoded, self.clock() + CODE_LIFETIME))
        try:
            self.mailer(email, kind, code)
        except Exception:
            with self._write() as db:
                db.execute("DELETE FROM challenges WHERE token=?", (token,))
            raise
        return cookie

    def register(self, username, email, password, ip):
        name, name_key = username_parts(username)
        email = email_address(email)
        check_password(password)
        self.mail_limit(email, ip)
        with closing(self._connection()) as db:
            if db.execute("SELECT 1 FROM users WHERE name_key=? OR email=?", (name_key, email)).fetchone():
                raise conflict()
        return self._insert_challenge("register", email, name, name_key, secret_hash(password))

    def resend(self, email, cookie, ip):
        email = email_address(email)
        self.mail_limit(email, ip)
        with closing(self._connection()) as db:
            row = db.execute("""SELECT * FROM challenges WHERE token=? AND email=? AND kind='register'
                                AND expires>?""", (digest(cookie), email, self.clock())).fetchone()
        if row is None:
            raise missing_signup()
        new_cookie = self._insert_challenge("register", email, row["username"], row["name_key"], row["password_hash"])
        with self._write() as db:
            db.execute("DELETE FROM challenges WHERE token=?", (row["token"],))
        return new_cookie

    def forgot(self, email, ip):
        email = email_address(email)
        self.mail_limit(email, ip)
        with closing(self._connection()) as db:
            known = db.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone()
        if known:
            self._insert_challenge("reset", email)

    def _check_code(self, db, row, code):
        if row is None or row["expires"] <= self.clock() or row["attempts"] >= 5:
            return False
        if re.fullmatch(r"[0-9]{6}", code) and matches(code, row["code_hash"]):
            return True
        db.execute("UPDATE challenges SET attempts=attempts+1 WHERE token=?", (row["token"],))
        return False

    def _new_session(self, db, user_id, remember, previous):
        if previous:
            db.execute("DELETE FROM sessions WHERE token=?", (digest(previous),))
        cookie = secrets.token_urlsafe(32)
        ttl = LONG_SESSION if remember else SHORT_SESSION
        db.execute("INSERT INTO sessions VALUES (?,?,?)", (digest(cookie), user_id, self.clock() + ttl))
        return cookie

    def verify(self, email, code, signup_cookie, previous, ip):
        email = email_address(email)
        self.limit(("verify-ip:" + ip, 600, 60))
        if not signup_cookie:
            raise missing_signup()
        with self._write() as db:
            row = db.execute("SELECT * FROM challenges WHERE token=? AND email=? AND kind='register'",
                             (digest(signup_cookie), email)).fetchone()
            if self._check_code(db, row, code):
                user = {"id": uuid4().hex, "username": row["username"], "email": email}
                try:
                    db.execute("INSERT INTO users VALUES (?,?,?,?,?)",
                               (user["id"], user["username"], row["name_key"], email, row["password_hash"]))
                except sqlite3.IntegrityError:
                    raise conflict() from None
                db.execute("DELETE FROM challenges WHERE kind='register' AND (email=? OR name_key=?)",
                           (email, row["name_key"]))
                return user, self._new_session(db, user["id"], False, previous)
        # Exit the transaction before rejecting so that failed attempts are durable.
        raise invalid_code()

    def reset(self, email, code, password, ip):
        email = email_address(email)
        check_password(password)
        self.limit(("reset-ip:" + ip, 600, 60))
        with self._write() as db:
            row = db.execute("""SELECT * FROM challenges WHERE email=? AND kind='reset'
                                ORDER BY rowid DESC LIMIT 1""", (email,)).fetchone()
            if self._check_code(db, row, code):
                db.execute("UPDATE users SET password_hash=? WHERE email=?", (secret_hash(password), email))
                db.execute("DELETE FROM sessions WHERE user_id=(SELECT id FROM users WHERE email=?)", (email,))
                db.execute("DELETE FROM challenges WHERE email=?", (email,))
                return
        raise invalid_code()

    def login(self, username, password, remember, previous, ip):
        _, name_key = username_parts(username)
        self.limit(("login-ip:" + ip, 600, 60), ("login-name:" + name_key, 600, 15))
        if len(password) > 128:
            raise ApiError(401, "invalid_credentials", "用户名或密码错误。")
        with closing(self._connection()) as db:
            row = db.execute("SELECT * FROM users WHERE name_key=?", (name_key,)).fetchone()
            if row is None:
                pending = db.execute("""SELECT * FROM challenges WHERE name_key=? AND kind='register'
                                        AND expires>? ORDER BY rowid DESC LIMIT 1""", (name_key, self.clock())).fetchone()
                if pending and matches(password, pending["password_hash"]):
                    # Restore browser verification context only after proving knowledge of its password.
                    cookie = secrets.token_urlsafe(32)
                    with self._write() as writer:
                        changed = writer.execute("UPDATE challenges SET token=? WHERE token=?",
                                                 (digest(cookie), pending["token"])).rowcount
                    if changed:
                        return {"email": pending["email"]}, cookie, False
                elif not pending:
                    secret_hash(password)  # Match the cost of checking a known username.
            elif matches(password, row["password_hash"]):
                with self._write() as writer:
                    if writer.execute("SELECT 1 FROM users WHERE id=? AND password_hash=?",
                                      (row["id"], row["password_hash"])).fetchone():
                        return public_user(row), self._new_session(writer, row["id"], remember, previous), True
        raise ApiError(401, "invalid_credentials", "用户名或密码错误。")

    def current(self, cookie):
        if not cookie:
            return None
        with closing(self._connection()) as db:
            row = db.execute("""SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id
                                WHERE sessions.token=? AND sessions.expires>?""",
                             (digest(cookie), self.clock())).fetchone()
        return public_user(row) if row else None

    def logout(self, cookie):
        if cookie:
            with self._write() as db:
                db.execute("DELETE FROM sessions WHERE token=?", (digest(cookie),))
