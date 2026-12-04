import json
from dataclasses import asdict

from backend.core.config import LANGUAGES, ROOT
from .corpus_loader import related_examples
from .prompts import INTERPRETER, SIDE_INTERPRETER
from .trade_knowledge import search_knowledge


READER_INSTRUCTIONS = json.loads((ROOT / "shared" / "reader-languages.json").read_text(encoding="utf-8"))


def reader_system(prompt: str, language: str) -> dict:
    return {"role": "system", "content": f"{prompt}\n<reader_language code=\"{language}\">{READER_INSTRUCTIONS[language]}</reader_language>"}


def reader_context(message: dict) -> dict:
    """Accept the session's projection and send only conversational fields to the model."""
    fields = ("id", "created_at", "is_mine", "sender_role", "source_lang", "target_lang",
              "original", "translation", "segments", "refs", "insights")
    return {key: message[key] for key in fields if key in message}


def data_message(payload: dict) -> dict:
    return {"role": "user", "content": json.dumps(payload, ensure_ascii=False)}


def build_translation_messages(history: list[dict], current: dict, overview: list[dict]) -> list[dict]:
    # Translation history needs the words and speaker, not every previous annotation.
    window = []
    for message in history[-12:]:
        turn = {k: message[k] for k in ("is_mine", "sender_role", "source_lang", "target_lang") if k in message}
        for field in ("original", "translation"):
            value = message.get(field, "")
            turn[field] = value if len(value) <= 360 else value[:180] + "…" + value[-179:]
        window.append(turn)
    recent = [turn["original"] + " " + turn["translation"] for turn in window[-4:]]
    original = current["original"]
    documents = [{k: doc[k] for k in ("doc_id", "filename") if k in doc}
                 | {"summary": doc.get("summary", "")[:240], "keywords": doc.get("keywords", [])[:8]}
                 for doc in overview[:12]]
    return [reader_system(INTERPRETER, current["target_lang"]), data_message({
        "trade_knowledge": [asdict(entry) for entry in search_knowledge(original, recent)],
        "reference_dialogues": related_examples(original, recent),
        "history": window, "meeting_documents": documents,
        "current": {**reader_context(current), "source_language": LANGUAGES[current["source_lang"]],
                    "target_language": LANGUAGES[current["target_lang"]]},
        "output_instruction": (f"译文、所有 note、subtext、risk、每个 suggested_question 及 uncertainty "
                               f"全部使用 {LANGUAGES[current['target_lang']]}。参考资料里的语言不是答复语言。"
                               "只讨论当前条款。历史中的其他话题只有与当前发言明确关联时才使用。"),
    })]


def build_side_messages(language: str, history: list[dict], overview: list[dict],
                        selected: dict, selection) -> list[dict]:
    return [reader_system(SIDE_INTERPRETER, language), data_message({
        "reader_language": LANGUAGES[language], "history": [reader_context(m) for m in history],
        "meeting_documents": overview, "selected_message": reader_context(selected),
        "selected_view": selection.view, "selection": selection.selection,
        "selection_start": selection.selection_start,
    })]
