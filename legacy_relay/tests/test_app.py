"""Integration tests against a scripted, local chat-completions provider."""

import json
import threading
import unittest
import uuid
from collections import deque
from contextlib import contextmanager
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from fastapi.testclient import TestClient

from app import app


def tool_reply(segments):
    return tool_arguments(json.dumps({"segments": segments}, ensure_ascii=False))


def tool_arguments(arguments):
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": "call_" + uuid.uuid4().hex,
            "type": "function",
            "function": {"name": "submit_translation", "arguments": arguments},
        }],
    }


def plain_reply(text):
    return {"role": "assistant", "content": text}


class Provider:
    """Records real HTTP requests. Replies are queued in order by each test."""

    def __init__(self):
        self.requests = []
        self.replies = deque()
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                if self.path != "/v1/chat/completions":
                    self.send_error(404)
                    return
                payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                provider.requests.append(payload)
                if not provider.replies:
                    self.send_error(500, "Unscripted model call")
                    return
                reply = provider.replies.popleft()
                result = {"id": "local", "object": "chat.completion", "choices": [{
                    "index": 0, "message": reply,
                    "finish_reason": "tool_calls" if reply.get("tool_calls") else "stop",
                }]}
                body = json.dumps(result).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_port}/v1"
        self.worker = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.worker.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.worker.join()

    def prompt(self, index=-1):
        return json.dumps(self.requests[index]["messages"], ensure_ascii=False)


class TranslationFlowTest(unittest.TestCase):
    def setUp(self):
        self.provider = Provider()
        self.addCleanup(self.provider.close)
        self.client = TestClient(app)
        self.client.__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)

    @contextmanager
    def workspace(self):
        with self.client.websocket_connect("/api/live") as socket:
            opened = socket.receive_json()
            headers = {"Authorization": "Bearer " + opened["token"]}
            yield "/api/rooms/" + opened["room"]["id"], headers

    def configure(self, headers):
        reply = self.client.put("/api/config", headers=headers, json={
            "base_url": self.provider.url, "model": "offline-model", "api_key": "dummy-secret",
        })
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertNotIn("dummy-secret", reply.text)

    def send(self, room, headers, speaker, text, request_id=None):
        return self.client.post(room + "/messages", headers=headers, json={
            "speaker": speaker, "text": text, "request_id": request_id or str(uuid.uuid4()),
        })

    def read_room(self, room, headers):
        reply = self.client.get(room, headers=headers)
        self.assertEqual(reply.status_code, 200, reply.text)
        return reply.json()

    def test_workbench_assets_are_served_at_their_html_urls(self):
        class Assets(HTMLParser):
            def __init__(self):
                super().__init__()
                self.urls = []

            def handle_starttag(self, tag, attrs):
                attrs = dict(attrs)
                if tag == "script" and "src" in attrs:
                    self.urls.append(attrs["src"])
                if tag == "link" and attrs.get("rel") == "stylesheet":
                    self.urls.append(attrs["href"])

        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        assets = Assets()
        assets.feed(page.text)
        self.assertGreaterEqual(len(assets.urls), 2)
        for url in assets.urls:
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200, url)
                self.assertNotIn("text/html", response.headers["content-type"])

    def test_translation_context_replay_and_private_side_thread(self):
        with self.workspace() as (room, headers):
            self.configure(headers)
            original = "🧪项目R17可以先试水。怎么试水？"
            segments = [{"text": "For project R17, let's ", "note": None}, {
                "text": "test the waters", "note": "Try on a small scale before committing.",
            }, {"text": ".", "note": None}]
            self.provider.replies.append(tool_reply(segments))
            send_id = str(uuid.uuid4())
            first = self.send(room, headers, "A", original, send_id)
            self.assertEqual(first.status_code, 200, first.text)
            first_message = first.json()["messages"][0]
            self.assertEqual(first_message["translation"], "For project R17, let's test the waters.")
            self.assertEqual(first_message["segments"], segments)
            self.assertIn("submit_translation", [
                tool["function"]["name"] for tool in self.provider.requests[0]["tools"]
            ])
            replay = self.send(room, headers, "A", original, send_id)
            self.assertEqual(replay.status_code, 200, replay.text)
            self.assertEqual(replay.json()["messages"], first.json()["messages"])
            self.assertEqual(len(self.provider.requests), 1)

            invalid_selection = self.client.post(room + "/side", headers=headers, json={
                "message_id": first_message["id"], "view": "translation",
                "selection": "an unrelated selection", "viewer": "B",
            })
            self.assertIn(invalid_selection.status_code, (400, 422))
            self.assertEqual(len(self.provider.requests), 1)
            selected = {
                "message_id": first_message["id"], "view": "original", "viewer": "A",
                "selection": "试水", "selection_start": original.rindex("试水"),
            }
            wrong_offset = self.client.post(room + "/side", headers=headers, json={
                **selected, "selection_start": selected["selection_start"] + 1,
            })
            self.assertEqual(wrong_offset.status_code, 422)
            self.assertEqual(len(self.provider.requests), 1)
            self.provider.replies.append(plain_reply("It suggests a low-commitment trial."))
            side = self.client.post(room + "/side", headers=headers, json=selected)
            self.assertEqual(side.status_code, 200, side.text)
            supplied = json.loads(self.provider.requests[-1]["messages"][-1]["content"])
            self.assertEqual(supplied["selection_start_codepoint"], original.rindex("试水"))
            self.assertEqual(supplied["selection"], "试水")
            self.assertIn(original, self.provider.prompt())
            self.assertIn("test the waters", self.provider.prompt())
            private_question = "Could this imply we need sample S89?"
            self.provider.replies.append(plain_reply("It could, but samples are not mentioned."))
            followup = self.client.post(room + "/side/" + side.json()["id"],
                                        headers=headers, json={"text": private_question})
            self.assertEqual(followup.status_code, 200, followup.text)
            self.assertIn(side.json()["reply"], self.provider.prompt())
            self.assertIn(private_question, self.provider.prompt())
            self.assertEqual(len(self.read_room(room, headers)["messages"]), 1)

            self.provider.replies.append(tool_reply([{"text": "那就下周先试一下。", "note": None}]))
            second = self.send(room, headers, "B", "Let's try that next week.")
            self.assertEqual(second.status_code, 200, second.text)
            self.assertEqual([m["speaker"] for m in second.json()["messages"]], ["A", "B"])
            self.assertIn(original, self.provider.prompt())
            self.assertIn("Let's try that next week.", self.provider.prompt())
            self.assertNotIn(private_question, self.provider.prompt())

    def test_room_switch_preserves_languages_and_separate_histories(self):
        with self.workspace() as (room, headers):
            self.configure(headers)
            changed = self.client.patch(room, headers=headers, json={"languages": {"A": "ja", "B": "en"}})
            self.assertEqual(changed.status_code, 200, changed.text)
            self.provider.replies.append(tool_reply([{"text": "Sample H42", "note": None}]))
            first = self.send(room, headers, "A", "サンプルH42")
            self.assertEqual(first.status_code, 200, first.text)
            languages = {"A": "en", "B": "zh"}
            created = self.client.post("/api/rooms", headers=headers, json={"languages": languages})
            self.assertIn(created.status_code, (200, 201), created.text)
            fresh = "/api/rooms/" + created.json()["id"]
            self.assertEqual(created.json()["languages"], languages)
            self.assertEqual(created.json()["messages"], [])
            self.provider.replies.append(tool_reply([{"text": "你好。", "note": None}]))
            second = self.send(fresh, headers, "A", "Hello.")
            self.assertEqual(second.status_code, 200, second.text)
            self.assertNotIn("H42", self.provider.prompt())
            self.assertEqual(self.read_room(room, headers)["messages"], first.json()["messages"])
            listed = self.client.get("/api/rooms", headers=headers).json()["rooms"]
            self.assertEqual({r["id"] for r in listed}, {changed.json()["id"], created.json()["id"]})

    def test_workspace_isolation_and_disconnect(self):
        with self.workspace() as (first_room, owner):
            self.configure(owner)
            with self.workspace() as (other_room, other):
                self.assertNotEqual(first_room, other_room)
                self.assertIn(self.client.get(first_room, headers=other).status_code, (403, 404))
                self.assertIn(self.client.get(other_room, headers=owner).status_code, (403, 404))
                self.assertNotIn(first_room.split("/")[-1],
                                 self.client.get("/api/rooms", headers=other).text)
                self.assertEqual(self.read_room(other_room, other)["messages"], [])
        self.assertIn(self.client.get("/api/rooms", headers=owner).status_code, (401, 403))
        self.assertIn(self.client.get("/api/rooms", headers=other).status_code, (401, 403))

    def test_malformed_tool_response_is_repaired_or_rolled_back(self):
        with self.workspace() as (room, headers):
            self.configure(headers)
            self.provider.replies.extend([tool_arguments("{"), tool_reply([
                {"text": "Can we discuss this tomorrow?", "note": None},
            ])])
            repaired = self.send(room, headers, "A", "明天再谈？")
            self.assertEqual(repaired.status_code, 200, repaired.text)
            self.assertEqual(len(self.provider.requests), 2)
            before = repaired.json()["messages"]

            self.provider.replies.extend(tool_arguments("{") for _ in range(10))
            failure = self.send(room, headers, "B", "Possibly.")
            self.assertGreaterEqual(failure.status_code, 400)
            self.assertLess(len(self.provider.requests) - 2, 10)
            self.assertEqual(self.read_room(room, headers)["messages"], before)


if __name__ == "__main__":
    unittest.main()
