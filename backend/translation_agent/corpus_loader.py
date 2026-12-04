"""Few-shot material. CSV annotations identify spans in the source language."""

import csv
from functools import lru_cache
import re

from backend.core.config import ROOT


CORPUS_PATH = ROOT / "语料" / "连续对话.csv"
GOLD_TURNS = {("1", 1), ("1", 3), ("1", 4), ("2", 1), ("2", 3)}


@lru_cache(maxsize=1)
def load_corpus_examples() -> list[dict]:
    with CORPUS_PATH.open(encoding="utf-8-sig", newline="") as source:
        return [dialogue_example(row) for row in csv.DictReader(source)]


def dialogue_example(row: dict[str, str]) -> dict:
    annotations = []
    for kind, span, note in (
        ("term", "专业术语高光片段（黄色）", "专业术语悬浮解释"),
        ("phrase", "虚线下划线表达片段", "点击后的表达解释"),
    ):
        if row[span]:
            annotations.append({"kind": kind, "source_span": row[span], "note": row[note]})
    return {
        "dialogue_id": row["对话编号"], "topic": row["主题"], "turn": int(row["轮次"]),
        "speaker": row["角色"], "source_language": row["原文语言"], "original": row["消息原文"],
        "translation": row["自然翻译"], "source_annotations": annotations,
        "subtext_or_risk": row["言外之意或交易风险"],
        "suggested_question": row["推荐的问问AI问题"], "editorial_uncertainty": row["不确定项提醒"],
    }


def document_example() -> dict:
    ref = {"doc_id": "example-quote", "filename": "quote_2026.txt", "chunk_id": "c1",
           "excerpt": "MOQ 500 pcs，报价 FOB 深圳 $12.5/pcs，付款 30% 定金 + 70% 见提单复印件。"}
    return {
        "original": "Can we do 300 pcs at the quoted price?",
        "target_language": "简体中文",
        "steps": [
            {"name": "search_meeting_docs", "arguments": {"query": "MOQ 数量 报价"},
             "result": [ref]},
            {"name": "submit_translation", "arguments": {
                "segments": [
                    {"text": "订300件可以按", "kind": "plain", "note": None, "refs": []},
                    {"text": "之前的报价", "kind": "doc_ref", "refs": [ref],
                     "note": "报价单列明最低起订量为500件。"},
                    {"text": "吗？", "kind": "plain", "note": None, "refs": []},
                ],
                "insights": {
                    "subtext": "客户想确认小批量订单能否沿用原单价。",
                    "risk": "300件低于报价单中的最低起订量，原单价能否适用需要确认。",
                    "suggested_questions": ["若只订300件，单价和付款条件如何调整？"],
                    "uncertainty": "供应商尚未同意降低起订量。",
                },
            }},
        ],
    }


def gold_examples() -> list[dict]:
    """Align each annotation to its *translated* span and keep insights in the target language."""
    examples = []
    sources = {(e["dialogue_id"], e["turn"]): e["original"] for e in load_corpus_examples()}

    def add(key, pieces, subtext, risk, question, uncertainty):
        segments = []
        for piece in pieces:
            if isinstance(piece, str):
                segments.append({"text": piece, "kind": "plain"})
            else:
                text, kind, note = piece
                segments.append({"text": text, "kind": kind, "note": note})
        examples.append({"original": sources[key], "steps": [{"name": "submit_translation", "arguments": {
            "segments": segments, "insights": {"subtext": subtext, "risk": risk,
            "suggested_questions": [question], "uncertainty": uncertainty}}}]})

    add(("1", 1), ["我们的", ("采购订单", "term", "PO，即买方向卖方发出的采购订单。"),
                   "正在审批，请先", ("预留产能", "phrase", "希望在订单确认前保留排期。"), "。"],
        "买方希望先保住排期，订单仍待批准。", "若订单取消，卖方可能承担空置成本。",
        "可否约定最迟下单日及释放排期的条件？", "尚未说明预留期限或是否支付定金。")
    add(("1", 3), ["我们的标准付款条件是", ("赊销", "term", "OA，即先交货后付款。"), "，",
                   ("自发票日起60天", "phrase", "付款期限从开票日算起。"), "付款。"],
        "买方要求卖方提供60天信用。", "发货至到期之间卖方承担资金占用和回款风险。",
        "怎样确认授信额度及逾期处理？", "尚未说明信用额度和逾期补救措施。")
    add(("1", 4), ["From which date does the ", ("credit period", "term", "The agreed time allowed for payment."),
                   " start?"], "The supplier wants a shared starting point for the payment clock.",
        "Different trigger dates could produce different due dates.", "Which document will establish the start date?",
        "The parties have not identified the triggering event.")
    add(("2", 1), ["用我们提供的", ("HS编码", "term", "用于商品归类的海关编码。"), "，",
                   ("以前清关一直很顺利", "phrase", "对方在引用过往经验。"), "，没有遇到质疑。"],
        "买方希望沿用以往的编码。", "若商品属性不同，旧编码可能导致本次申报归类错误。",
        "应根据哪些材质和用途资料核验编码？", "尚未核实本批商品与以往申报是否一致。")
    add(("2", 3), [("CIF", "term", "成本、保险费加运费。"), "意味着在货物安全抵达之前都由你方负责。"],
        "买方将安全到港理解为卖方的责任边界。", "按CIF通常在装运港装船时转移风险，双方可能混淆运费与风险。",
        "怎样向客户分别确认风险转移点和保险范围？", "未说明指定港口或双方采用的规则版本。")
    return [*examples, document_example()]


_STOP = set("the we can an a are is it to you our of for will your be on in at with and from how which".split())


def _features(text: str) -> set[str]:
    terms = set()
    for token in re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.casefold()):
        if token.isascii():
            if token not in _STOP:
                terms.add(token)
        else:
            terms.update(token[i:i + 2] for i in range(len(token) - 1))
    return terms


def related_examples(original: str, recent: list[str], limit: int = 3) -> list[dict]:
    query = _features(original)
    prior = _features(" ".join(recent))
    ranked = []
    for item in load_corpus_examples():
        if (item["dialogue_id"], item["turn"]) in GOLD_TURNS:
            continue
        terms = _features(item["original"] + " " + item["translation"])
        weight = len(terms) ** 0.5 or 1
        score = (len(query & terms) / weight, len(prior & terms) / weight)
        if any(score):
            ranked.append((score, item))
    ranked.sort(key=lambda match: match[0], reverse=True)
    return [{key: item[key] for key in ("original", "translation", "source_annotations", "subtext_or_risk")}
            for _, item in ranked[:limit]]
