import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.account_service import AccountService, SESSION_COOKIE
from backend.account_service.mail import SmtpMailer, unavailable
from backend.account_service.store import LONG_SESSION, SHORT_SESSION, matches
from backend.core.errors import ApiError
from backend.core.schemas import ProviderConfig
from backend.main import create_app


class Accounts(unittest.TestCase):
    email = "member@example.test"
    username = "跨境团队"
    password = "keep this password private"

    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.now = 1000000
        self.messages = []
        self.service = AccountService(self.dir / "accounts.sqlite3", self.capture, clock=lambda: self.now)
        self.app = create_app(ProviderConfig(), account_service=self.service, history_path=None)
        self.client = self.enterContext(TestClient(self.app, base_url="https://testserver"))

    def capture(self, email, kind, code):
        self.messages.append((email, kind, code))

    def post(self, route, payload, status=200, client=None, **kwargs):
        result = (client or self.client).post("/api/auth/" + route, json=payload, **kwargs)
        self.assertEqual(result.status_code, status, result.text)
        return result

    def register(self, **fields):
        return self.post("register", {"username": self.username, "password": self.password, "email": self.email, **fields})

    def signup(self):
        self.register()
        return self.post("verify-email", {"email": self.email, "code": self.messages[-1][2]})

    def test_register_login_cookie_persistence_and_logout(self):
        result = self.signup()
        user = result.json()["user"]
        self.assertEqual(set(user), {"id", "username", "email"})
        self.assertEqual(user["username"], self.username)
        header = next(h for h in result.headers.get_list("set-cookie") if h.startswith(SESSION_COOKIE + "="))
        for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/"):
            self.assertIn(flag, header)
        self.assertNotIn("Max-Age", header)
        short_cookie = self.client.cookies[SESSION_COOKIE]
        restarted = AccountService(self.service.path, self.capture, clock=lambda: self.now)
        self.assertEqual(restarted.current(short_cookie), user)
        self.now += SHORT_SESSION
        self.assertIsNone(restarted.current(short_cookie))
        self.assertEqual(self.client.get("/api/auth/me").json(), {"user": None})
        self.assertNotIn(SESSION_COOKIE, self.client.cookies)
        result = self.post("login", {"username": self.username, "password": self.password, "remember": True})
        self.assertIn(f"Max-Age={LONG_SESSION}", result.headers["set-cookie"])
        token = self.client.cookies[SESSION_COOKIE]
        self.now += SHORT_SESSION
        self.assertEqual(self.client.get("/api/auth/me").json(), {"user": user})
        with closing(sqlite3.connect(self.service.path)) as db:
            sql = "\n".join(db.iterdump())
            self.assertNotIn(token, sql)
            self.assertNotIn(self.password, sql)
        self.post("logout", {})
        self.assertIsNone(restarted.current(token))
        self.assertEqual(self.client.get("/api/auth/me").json(), {"user": None})
        self.assertNotIn(SESSION_COOKIE, self.client.cookies)

    def test_pending_verification_bound_to_browser_and_password(self):
        response = self.register()
        code = self.messages[-1][2]
        self.assertNotIn(code, response.text)
        with TestClient(self.app, base_url="https://testserver") as second:
            self.post("verify-email", {"email": self.email, "code": code}, 400, second)
            wrong = self.post("login", {"username": self.username, "password": "not my password"}, 401, second)
            self.assertNotIn(self.email, wrong.text)
            pending = self.post("login", {"username": self.username, "password": self.password}, 403, second)
            self.assertEqual(pending.json()["email"], self.email)
            self.assertEqual(pending.json()["code"], "email_unverified")
            self.assertIsNone(second.get("/api/auth/me").json()["user"])
            self.post("verify-email", {"email": self.email, "code": code}, client=second)
            self.assertEqual(second.get("/api/auth/me").json()["user"]["email"], self.email)
        self.post("verify-email", {"email": self.email, "code": code}, 400)

    def test_two_pending_registrations_for_one_email_use_independent_codes(self):
        self.register()
        first_code = self.messages[-1][2]
        self.now += 61
        with TestClient(self.app, base_url="https://testserver") as second:
            self.post("register", {"username": "second-user", "password": "another password", "email": self.email},
                      client=second)
            verified = self.post("verify-email", {"email": self.email, "code": first_code})
            self.assertEqual(verified.json()["user"]["username"], self.username)
            self.post("verify-email", {"email": self.email, "code": self.messages[-1][2]}, 400, second)

    def test_resend_cooldown_attempt_limit_and_expiration(self):
        self.register()
        self.post("resend-verification", {"email": self.email}, 429)
        code = self.messages[-1][2]
        wrong = "111111" if code != "111111" else "222222"
        for _ in range(5):
            self.post("verify-email", {"email": self.email, "code": wrong}, 400)
        self.post("verify-email", {"email": self.email, "code": code}, 400)
        self.now += 61
        self.post("resend-verification", {"email": self.email})
        self.now += 600
        self.post("verify-email", {"email": self.email, "code": self.messages[-1][2]}, 400)

    def test_reset_invalidates_all_sessions_and_is_single_use(self):
        self.signup()
        token1 = self.client.cookies[SESSION_COOKIE]
        with TestClient(self.app, base_url="https://testserver") as second:
            self.post("login", {"username": self.username, "password": self.password, "remember": True}, client=second)
            token2 = second.cookies[SESSION_COOKIE]
            self.now += 61
            unknown = self.post("forgot-password", {"email": "other@example.test"})
            self.assertEqual(len(self.messages), 1)
            known = self.post("forgot-password", {"email": self.email})
            self.assertEqual(unknown.json(), known.json())
            payload = {"email": self.email, "code": self.messages[-1][2], "password": "only this new password"}
            self.assertEqual(self.messages[-1][:2], (self.email, "reset"))
            self.post("reset-password", payload)
            self.post("reset-password", payload, 400)
            self.assertIsNone(self.service.current(token1))
            self.assertIsNone(self.service.current(token2))
            self.post("login", {"username": self.username, "password": self.password}, 401)
            self.post("login", {"username": self.username, "password": payload["password"]})

    def test_concurrent_verification_only_creates_one_session(self):
        self.register()
        signup = self.client.cookies["yipact_signup"]
        code = self.messages[-1][2]

        def verify():
            with TestClient(self.app, base_url="https://testserver") as api:
                return api.post("/api/auth/verify-email", headers={"Cookie": "yipact_signup=" + signup},
                                json={"email": self.email, "code": code}).status_code

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = [executor.submit(verify) for _ in range(2)]
        self.assertEqual(sorted(r.result() for r in results), [200, 400])

    def test_reset_during_password_check_cannot_issue_stale_login(self):
        self.signup()
        self.now += 61
        self.post("forgot-password", {"email": self.email})
        checked, resume = threading.Event(), threading.Event()

        def pause_old_password(value, encoded):
            valid = matches(value, encoded)
            if value == self.password:
                checked.set()
                self.assertTrue(resume.wait(5))
            return valid

        with patch("backend.account_service.store.matches", side_effect=pause_old_password), ThreadPoolExecutor() as pool:
            login = pool.submit(self.service.login, self.username, self.password, True, None, "test")
            try:
                self.assertTrue(checked.wait(5))
                self.post("reset-password", {"email": self.email, "code": self.messages[-1][2], "password": "new password"})
            finally:
                resume.set()
            with self.assertRaises(ApiError) as error:
                login.result()
            self.assertEqual(error.exception.code, "invalid_credentials")
        with closing(sqlite3.connect(self.service.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0], 0)

    def test_failed_mail_has_no_usable_challenge(self):
        def failure(*_):
            raise unavailable()
        self.service.mailer = failure
        response = self.post("register", {"username": self.username, "password": self.password, "email": self.email}, 503)
        self.assertEqual(response.json()["code"], "email_unavailable")
        with closing(sqlite3.connect(self.service.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM challenges").fetchone()[0], 0)
        self.now += 61
        self.service.mailer = self.capture
        self.signup()

    def test_origin_validation_and_input_errors_do_not_expose_password(self):
        payload = {"username": self.username, "password": self.password, "email": self.email}
        for origin in ("https://other.example", "null", "https://testserver:444", "http://testserver"):
            self.assertEqual(self.post("register", payload, 403, headers={"Origin": origin}).json()["code"], "origin_denied")
        self.assertFalse(self.messages)
        self.post("register", dict(payload, username="/"), 422)
        self.post("register", dict(payload, email="bad\nheader@test"), 422)
        self.post("register", dict(payload, password="short"), 422)
        result = self.post("register", dict(payload, extra=self.password), 422)
        self.assertNotIn(self.password, result.text)
        self.post("register", payload, headers={"Origin": "https://testserver"})

    def test_smtp_configuration_and_tls_delivery(self):
        config = self.dir / "config.local.toml"
        config.write_text('[smtp]\nhost="smtp.example.test"\nsecurity="ssl"\nport=465\n'
                          'username="sender@example.test"\npassword=""\n', encoding="utf-8")
        with patch("backend.account_service.mail.ROOT", self.dir), patch.dict("os.environ", {}, clear=True):
            with self.assertRaisesRegex(Exception, "503"):
                SmtpMailer().check_ready()
            with patch.dict("os.environ", {"YIPACT_SMTP_PASSWORD": "test-only"}), patch("smtplib.SMTP_SSL") as smtp:
                SmtpMailer()(self.email, "register", "123456")
                self.assertEqual(smtp.call_args.args, ("smtp.example.test", 465))
                self.assertIn("context", smtp.call_args.kwargs)
                smtp.return_value.login.assert_called_once_with("sender@example.test", "test-only")
                message = smtp.return_value.send_message.call_args.args[0]
                self.assertEqual(message["To"], self.email)
                self.assertIn("123456", message.get_content())
                self.assertNotIn("test-only", message.as_string())
