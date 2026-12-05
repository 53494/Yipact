import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from backend.account_service import AccountService, SESSION_COOKIE
from backend.core.schemas import ProviderConfig
from backend.main import create_app


class AccountSocketTests(unittest.TestCase):
    def test_revoked_cookie_stops_open_socket_and_http_access(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        inbox = {}
        accounts = AccountService(folder / "accounts.sqlite3", lambda email, _, code: inbox.update({email: code}))
        app = create_app(ProviderConfig(), account_service=accounts, history_path=None)
        api = self.enterContext(TestClient(app))
        api.headers["X-Client-Id"] = str(uuid4())
        address = "websocket@example.test"
        api.post("/api/auth/register", json={"username": "reader", "email": address, "password": "test reader 123"})
        result = api.post("/api/auth/verify-email", json={"email": address, "code": inbox[address]})
        self.assertEqual(result.status_code, 200)
        cookie = api.cookies[SESSION_COOKIE]

        code = api.post("/api/meetings", json={}).json()["code"]
        url = f"/ws/sessions/{code}?client_id={uuid4()}"
        with api.websocket_connect(url) as socket:
            self.assertEqual(socket.receive_json()["type"], "session.snapshot")
            self.assertEqual(api.post("/api/auth/logout").status_code, 200)
            socket.send_json({"type": "ping"})
            with self.assertRaises(WebSocketDisconnect) as closed:
                socket.receive_json()
            self.assertEqual(closed.exception.code, 4401)
        response = api.get("/api/meetings/" + code, headers={"Cookie": f"{SESSION_COOKIE}={cookie}"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()["code"], "session_expired")
