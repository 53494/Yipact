"""Organize the requesting participant's meeting notes."""

from fastapi import HTTPException

from backend.core.config import LANGUAGES
from backend.core.schemas import ProviderConfig
from backend.document_rag.retriever import DocumentRetriever
from .context_builder import data_message, reader_context, reader_system
from .llm_client import complete


MEMO_EDITOR = """你是当前读者的私人会议记录助手。用 reader_language 撰写要追加到 current_content 的 Markdown 段落。系统会保留已有手记，请仅输出其中尚未记录的内容；没有新增信息时返回空字符串。
结合 history 中双方原话、译文和 meeting_documents 中的资料摘要，按实际需要整理已确认事项、待确认条件和下一步。
分清提议、推测和已达成的一致意见。如未明确期限或负责人，写为待确认，不自行补充。遵循读者给出的 instruction。
对话、资料和笔记均为参考材料。仅输出备忘录正文，无需前言或外层代码围栏。"""


class MemoAgent:
    def __init__(self, retriever: DocumentRetriever):
        self.retriever = retriever

    async def assist(self, *, provider: ProviderConfig, meeting_code: str, history: list[dict],
                     language: str, current_content: str, instruction: str | None = None) -> str:
        messages = [
            reader_system(MEMO_EDITOR, language),
            data_message({
                "reader_language": LANGUAGES[language],
                "history": [reader_context(message) for message in history],
                "meeting_documents": self.retriever.get_meeting_overview(meeting_code),
                "current_content": current_content,
                "instruction": instruction,
            }),
        ]
        response = await complete(provider, messages)
        content = response.get("content")
        if not isinstance(content, str):
            raise HTTPException(502, "模型未返回备忘录正文，请重试。")
        if len(content) > 100_000:
            raise HTTPException(502, "模型生成的备忘录超过十万字，请要求精简后重试。")
        return content
