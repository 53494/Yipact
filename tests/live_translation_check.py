"""Opt-in live provider acceptance check: py -3 -m tests.live_translation_check.

Each scenario uses a fresh meeting and only synthetic or public sample material.
Unittest discovery does not execute these network calls.
"""
import argparse
import csv
import json
import re
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.core.config import ROOT
from backend.main import create_app


def scenarios():
    with (ROOT / "语料" / "连续对话.csv").open(encoding="utf-8-sig", newline="") as source:
        rows = {(r["对话编号"], r["轮次"]): r for r in csv.DictReader(source)}

    def turn(group, index):
        row = rows[str(group), str(index)]
        return ("zh" if row["原文语言"] == "中文" else "en", row["消息原文"])

    return {
        "orders": [turn(1, i) for i in (1, 2, 3, 4)],
        "shipping": [turn(2, i) for i in (1, 3, 4)],
        "payment": [turn(3, i) for i in (1, 4, 5)] + [("zh", "好的，谢谢。")],
        "quote": [("en", "Would your quoted unit price still apply to an order of 420 pieces?")],
    }


def run_group(group):
    name, turns = group
    people = {lang: {"X-Client-Id": str(uuid4())} for lang in ("zh", "en")}
    with TestClient(create_app()) as api:
        def post(path, lang, **kwargs):
            response = api.post(path, headers=people[lang], **kwargs)
            if response.is_error:
                raise RuntimeError(f"{name}: HTTP {response.status_code}")
            return response.json()

        docs = []
        if name == "quote":
            quote = "MOQ 750 pieces. Price USD 18.40 per piece FOB Ningbo. Smaller lots require a new quote."
            docs.append(post("/api/documents/upload", "zh", files={"file": ("terms-live.txt", quote)})["doc_id"])
        room = post("/api/meetings", "zh", json={"language": "zh", "doc_ids": docs})["code"]
        post("/api/meetings/join", "en", json={"language": "en", "code": room})
        passed = True
        for source, original in turns:
            target = "zh" if source == "en" else "en"
            request_id = str(uuid4())
            reader = people[target]["X-Client-Id"]
            with api.websocket_connect(f"/ws/sessions/{room}?client_id={reader}") as ws:
                ws.receive_json()
                post(f"/api/sessions/{room}/messages", source, json={"text": original, "request_id": request_id})
                while True:
                    packet = ws.receive_json()
                    message = packet["payload"].get("message", {})
                    if (message.get("request_id") == request_id and packet["type"] in
                            {"message.translated", "message.translation_failed"}):
                        break
            if message["translation_status"] == "failed":
                print(json.dumps({"group": name, "source": original, "failure": message["translation_error"]},
                                 ensure_ascii=False), flush=True)
                return False
            parts = message["segments"]
            translated = message["translation"]
            insights = message["insights"]
            filled = sum(map(bool, insights.values()))
            reader_text = [translated, insights["subtext"], insights["risk"], insights["uncertainty"],
                           *insights["suggested_questions"]]
            checks = {"dimensions": filled == (0 if original == "好的，谢谢。" else 4),
                      "reader_language": all(bool(re.search(r"[\u3400-\u9fff]", value)) == (target == "zh")
                                             for value in reader_text if value),
                      "spacing": "\n" not in translated and "".join(p["text"] for p in parts) == translated}
            if target == "en":
                checks["word_boundaries"] = not any(re.search(r"[a-zA-Z]$", a["text"])
                                                    and re.match(r"[a-zA-Z]", b["text"])
                                                    for a, b in zip(parts, parts[1:]))
            if docs:
                refs = [ref for p in parts if p["kind"] == "doc_ref" for ref in p["refs"]]
                checks["own_quote"] = bool(refs) and all(r["doc_id"] == docs[0] and r["excerpt"] in quote for r in refs)
                checks["quantity"] = "420" in translated and "750" in json.dumps([parts, insights], ensure_ascii=False)
                checks["faithful"] = "750" not in translated and "18.40" not in translated
            passed &= all(checks.values())
            print(json.dumps({"group": name, "source": original, "translation": translated,
                              "segments": [[p["kind"], p["text"]] for p in parts],
                              "insights": insights, "checks": checks}, ensure_ascii=False), flush=True)
        return passed


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("groups", nargs="*", help="orders, shipping, payment, quote (default: all)")
    args = parser.parse_args()
    cases = scenarios()
    with ThreadPoolExecutor(max_workers=3) as workers:
        results = list(workers.map(run_group, [(name, cases[name]) for name in args.groups or cases]))
    raise SystemExit(0 if all(results) else 1)
