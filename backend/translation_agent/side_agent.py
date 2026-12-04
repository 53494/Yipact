from fastapi import HTTPException

from backend.core.schemas import ProviderConfig, Selection
from backend.document_rag.retriever import DocumentRetriever
from .context_builder import build_side_messages
from .llm_client import complete


async def side_answer(provider: ProviderConfig, messages: list[dict]) -> str:
    reply = await complete(provider, messages)
    content = reply.get("content")
    if not isinstance(content, str) or not content.strip():
        raise HTTPException(502, "模型未返回可显示的解释，请重试。")
    return content.strip()


class SideAgent:
    def __init__(self, retriever: DocumentRetriever):
        self.retriever = retriever

    async def answer(self, *, provider: ProviderConfig, meeting_code: str, history: list[dict],
                     language: str, message: dict, selection: str, view: str,
                     thread: list[dict], selection_start: int | None = None) -> str:
        selected = Selection(message_id=message["id"], selection=selection, view=view,
                             selection_start=selection_start)
        messages = build_side_messages(language, history, self.retriever.get_meeting_overview(meeting_code),
                                       message, selected)
        return await side_answer(provider, [*messages, *thread])
