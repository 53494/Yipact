import json
import re
from dataclasses import dataclass, field

from fastapi import HTTPException

from backend.core.schemas import DocRef, MessageInsights, ProviderConfig, Segment, TranslationPayload
from backend.document_rag.retriever import DocumentRetriever
from .context_builder import build_translation_messages, data_message
from .llm_client import complete
from .prompts import MODEL_REF_FIELDS, SEARCH_DOCS_TOOL, TRANSLATION_TOOL, SearchQuery
from .trade_knowledge import alias_pattern, normalize, search_knowledge


DOCUMENT_MENTION = re.compile(
    r"报价|附件|报价单|文件|会前资料|合同中|上次的.{0,10}条款|原单价|之前的价格|"
    r"\b(quot(?:e|ed|ation)|attached|attachment|document|price sheet|previous terms|agreed terms)\b|"
    r"devis|pièce jointe|cotización|angebot|見積|添付|견적|첨부|عرض السعر", re.IGNORECASE)


def repeats_document_fact(payload: TranslationPayload, original: str, sources: list[DocRef]) -> bool:
    """Look for new, source-specific figures or verbatim quoted evidence in uncited annotations."""
    notes = " ".join([part.note or "" for part in payload.segments] + [
        payload.insights.risk or "", payload.insights.subtext or "", payload.insights.uncertainty or "",
        *payload.insights.suggested_questions,
    ])
    excerpts = "\n".join(ref.excerpt for ref in sources)
    figures = r"\d+(?:[.,]\d+)*"
    new_figures = set(re.findall(figures, notes)) - set(re.findall(figures, original))
    if new_figures & set(re.findall(figures, excerpts)):
        return True
    return any(quote in excerpts and quote not in original
               for quote in re.findall(r"""[“「"]([^”」"]{4,})[”」"]""", notes))


def wrong_annotation_language(insights: MessageInsights, segments: list[Segment], target_lang: str) -> bool:
    """Detect sustained prose in the wrong script, allowing names and short quotations."""
    native_script = {"ja": r"[ぁ-ヿ]", "ko": r"[가-힣]", "ar": r"[ء-ي]"}.get(target_lang)
    for field in (insights.subtext, insights.risk, insights.uncertainty, *insights.suggested_questions,
                  *(segment.note for segment in segments)):
        text = re.sub(r"""[“「"]([^”」"]{1,40})[”」"]""", "", field or "")
        chinese = len(re.findall(r"[\u3400-\u9fff]", text))
        words = len(re.findall(r"[A-Za-z]{2,}", text))
        if target_lang in {"en", "fr", "es", "de"} and chinese >= 8 and chinese > words * 2:
            return True
        if target_lang in {"zh", "zh-Hant", "yue"} and words >= 8 and chinese < 2:
            return True
        if native_script and not re.search(native_script, text):
            if words >= 8 or (target_lang != "ja" and chinese >= 12):
                return True
    return False


def shared_trade_acronym(original: str, translation: str) -> str | None:
    source, target = normalize(original), normalize(translation)
    for entry in search_knowledge(original, []):
        for alias in entry.terms:
            if alias.isascii() and alias.isupper():
                pattern = alias_pattern(alias)
                if pattern.search(source) and pattern.search(target):
                    return alias
    return None


def adds_document_aside(translation: str, original: str, refs: list[DocRef]) -> bool:
    # A file can support a note without becoming words that the speaker said.
    figures = r"\d+(?:[.,]\d+)*"
    original_figures = set(re.findall(figures, original))
    evidence = " ".join(ref.excerpt for ref in refs)
    document_only = set(re.findall(figures, evidence)) - original_figures
    for match in re.finditer(r"[（(][^）)]*[）)]|(?:资料显示|报价单列明|according to|document states)[^。!?]*",
                             translation, re.I):
        if document_only.intersection(re.findall(figures, match[0])):
            return True
    return False


@dataclass
class TranslationResult:
    segments: list[Segment]
    translation: str
    refs: list[DocRef]
    tool_trace: list[str]
    insights: MessageInsights = field(default_factory=MessageInsights)


def format_segments(segments: list[Segment], original: str, target_lang: str) -> list[Segment]:
    """Repair layout at model-generated spans while retaining intentional source paragraphs."""
    single_line = "\n" not in original and "\r" not in original
    spaced_language = target_lang not in {"zh", "zh-Hant", "yue", "ja"}
    output = []
    for part in segments:
        text = part.text
        if single_line and ("\n" in text or "\r" in text):
            text = re.sub(r"[^\S\r\n]*[\r\n]\s*", " " if spaced_language else "", text)
            text = re.sub(r" +(?=[,.!?;:，。！？；：])", "", text)
        if not text:
            continue
        if output and single_line and part.text.lstrip().startswith((",", ".", "，", "。")):
            # The model may terminate the *preceding* segment with an accidental newline.
            if previous_raw.endswith(("\n", "\r")):
                output[-1].text = output[-1].text.rstrip()
        if output and spaced_language:
            left = re.search(r"[A-Za-z]+$", output[-1].text)
            right = re.match(r"[A-Za-z]+", text)
            if left and right:
                joined = left[0] + right[0]
                # Keep names/identifiers that the speaker actually wrote as one word.
                if joined.casefold() not in original.casefold():
                    text = " " + text
        output.append(part.model_copy(update={"text": text}))
        previous_raw = part.text
    return [part for part in output if part.text]


class TranslationAgentLoop:
    def __init__(self, retriever: DocumentRetriever):
        self.retriever = retriever

    def search_docs(self, code: str, params: SearchQuery, original: str, overview: list[dict], must_search: bool):
        results = self.retriever.search(code, params.query, params.top_k)
        if results or not must_search:
            return results
        if params.query != original:
            results = self.retriever.search(code, original, params.top_k)
        if not results:
            # Locate a named or sole file across languages. Only indexed excerpts may be cited.
            mentioned = (params.query + " " + original).casefold()
            candidates = [doc for doc in overview if doc["filename"].casefold() in mentioned]
            if not candidates and len(overview) == 1:
                candidates = overview
            if candidates:
                hint = candidates[0]
                terms = " ".join(hint.get("keywords", [])[:8]) or hint.get("summary", "")[:160]
                if terms:
                    results = self.retriever.search(code, terms, params.top_k)
        return results

    async def translate(self, provider: ProviderConfig, meeting_code: str,
                        history: list[dict], current: dict, *, target_lang: str | None = None
                        ) -> TranslationResult:
        if target_lang is not None:
            current = {**current, "target_lang": target_lang}
        overview = self.retriever.get_meeting_overview(meeting_code)
        must_search = bool(overview and DOCUMENT_MENTION.search(current["original"]))
        messages = build_translation_messages(history, current, overview)
        tools = [TRANSLATION_TOOL, SEARCH_DOCS_TOOL] if overview else [TRANSLATION_TOOL]
        sources = {}
        citation_reminder_sent = False
        term_reminder_sent = False
        trace = []
        repairs = 0
        for _ in range(5):
            require_search_now = must_search and "search_meeting_docs" not in trace
            reply = await complete(provider, messages, tools=[SEARCH_DOCS_TOOL] if require_search_now else tools)
            calls = reply.get("tool_calls")
            feedback = "请每轮调用一个工具。提交非空 segments 与 insights，使用定义的 kind。doc_ref 必须附本次检索到的 ref 和原文摘录。"
            try:
                if not isinstance(calls, list) or len(calls) != 1:
                    raise ValueError
                call = calls[0]
                name = call["function"]["name"]
                arguments = call["function"]["arguments"]
                if name == "search_meeting_docs" and overview:
                    params = SearchQuery.model_validate_json(arguments)
                    if not isinstance(call.get("id"), str) or not call["id"]:
                        raise ValueError
                    results = self.search_docs(meeting_code, params, current["original"], overview, must_search)
                    for ref in results:
                        sources[ref.doc_id, ref.chunk_id] = ref
                    trace.append(name)
                    assistant = {**reply, "role": "assistant"}
                    messages.extend([assistant, {"role": "tool", "tool_call_id": call["id"],
                                      "content": json.dumps([ref.model_dump(include=MODEL_REF_FIELDS) for ref in results],
                                                            ensure_ascii=False)}])
                    continue
                if name != "submit_translation":
                    raise ValueError
                if require_search_now:
                    feedback = "当前原话明确援引资料。请先调用 search_meeting_docs 查询相关条款，不要依据摘要直接交付。"
                    raise ValueError
                payload = TranslationPayload.model_validate_json(arguments)
                if wrong_annotation_language(payload.insights, payload.segments, current["target_lang"]):
                    feedback = (f"上一版备注语言错误。请以 target_lang={current['target_lang']} 重写每个 note 和"
                                "全部四维 insights，包括所有推荐问题，保留原来的译文内容和真实资料引用。")
                    raise ValueError
                used = {}
                for part in payload.segments:
                    if part.refs:
                        part.kind = "doc_ref"
                    for index, ref in enumerate(part.refs):
                        key = (ref.doc_id, ref.chunk_id)
                        source = sources.get(key)
                        if not source or ref.filename != source.filename or not ref.excerpt.strip():
                            raise ValueError
                        if (ref.excerpt not in source.excerpt and
                                " ".join(ref.excerpt.split()) not in " ".join(source.excerpt.split())):
                            raise ValueError
                        # Two clauses can cite different ranges in the same search result.
                        citation = (ref.doc_id, ref.chunk_id, ref.excerpt)
                        if citation not in used:
                            used[citation] = self.retriever.enrich_ref(meeting_code, ref)
                        part.refs[index] = used[citation]
                translated = "".join(part.text for part in payload.segments)
                cited_length = sum(len(part.text.strip()) for part in payload.segments if part.refs)
                if must_search and cited_length > 12 and cited_length > len(translated.strip()) * 0.75:
                    feedback = ("引用覆盖了几乎整句。请保留完整译文，只把能指向文件的最短词组标成 doc_ref，"
                                "例如仅标“报价单价”，其余句子和标点保持普通文本。")
                    raise ValueError
                if used and adds_document_aside(translated, current["original"], list(used.values())):
                    feedback = ("译文多出了资料里的解释或数字。删除新增的解释，将 doc_ref 标在原话已有的"
                                "对应短语上。文件依据只写入 note、refs 或 insights。")
                    raise ValueError
                if (not term_reminder_sent and all(part.kind == "plain" for part in payload.segments)
                        and all(payload.insights.model_dump().values())):
                    acronym = shared_trade_acronym(current["original"], translated)
                    if acronym:
                        term_reminder_sent = True
                        feedback = f"请把译文中出现的专业术语 {acronym} 单独标为 term 并附简释，保留全部译文和备注。"
                        raise ValueError
                if must_search and sources and not used:
                    if not citation_reminder_sent or repeats_document_fact(payload, current["original"], list(sources.values())):
                        citation_reminder_sent = True
                        feedback = ("核对适用性：若使用了资料中的条件、数字或摘录，请把译文中对应的短语单独切成 "
                                    "kind=doc_ref，附上检索返回的 refs。如检索未提供适用依据，请移除未经证实的文件事实，"
                                    "再提交无引用译文并说明尚待确认的条件。")
                        raise ValueError
                trace.append(name)
                segments = format_segments(payload.segments, current["original"], current["target_lang"])
                return TranslationResult(segments, "".join(p.text for p in segments),
                                         list(used.values()), trace, payload.insights)
            except (ValueError, TypeError, KeyError, AttributeError):
                if repairs >= 3:
                    break
                repairs += 1
                messages.append(data_message({
                    "feedback": feedback,
                    "rejected_output": calls or reply.get("content"),
                }))
        raise HTTPException(502, "模型未能按格式提交译文，请重试。")
