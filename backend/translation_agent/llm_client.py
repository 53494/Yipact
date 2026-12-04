import asyncio
import ssl
from urllib.parse import urlsplit

import httpx
from backend.core.errors import ApiError
from fastapi import HTTPException

from backend.core.schemas import ProviderConfig

TLS_CONTEXT = ssl.create_default_context()


async def complete(provider: ProviderConfig, messages: list[dict], *, tools: list | None = None) -> dict:
    if not provider.model.strip():
        raise ApiError(409, "model_config", "请先在「模型配置」中填写模型和接口地址。")
    body = {"model": provider.model, "messages": messages, "stream": False}
    if tools:
        body["tools"] = tools
    host = urlsplit(provider.base_url).hostname
    if host == "api.deepseek.com" and provider.model == "deepseek-flash":
        body["thinking"] = {"type": "disabled"}
    key = provider.api_key.get_secret_value()
    if key and (not key.isascii() or not key.isprintable() or key.strip() != key):
        raise HTTPException(422, "模型密钥含无效的 HTTP 请求头字符，请检查模型配置。")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    endpoint = provider.base_url.rstrip("/") + "/chat/completions"
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(60, connect=5),
            verify=TLS_CONTEXT,
            trust_env=host not in {"localhost", "127.0.0.1", "::1"},
        ) as client:
            for attempt in range(2):
                try:
                    response = await client.post(endpoint, headers=headers, json=body)
                    break
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    if attempt == 1:
                        raise
                    await asyncio.sleep(0.25)
    except httpx.TimeoutException:
        raise HTTPException(504, "模型响应超时，请稍后重试。") from None
    except httpx.RequestError:
        raise ApiError(502, "model_config", "无法连接模型服务，请检查 API 地址和网络。") from None
    if not response.is_success:
        hint = {
            400: "请检查模型名、上下文长度和工具调用支持。",
            401: "请检查 API Key。", 403: "请检查模型访问权限。",
            404: "请检查 API 地址（含所需的 /v1 路径）和模型名。",
            429: "请求受限，请检查额度或稍后重试。",
        }.get(response.status_code, "请检查模型服务状态。")
        raise HTTPException(502, f"模型服务返回 HTTP {response.status_code}。{hint}")
    try:
        choice = response.json()["choices"][0]
        if choice.get("finish_reason") == "length":
            raise HTTPException(502, "模型输出被截断，请缩短本条消息后重试。")
        message = choice["message"]
        if not isinstance(message, dict):
            raise ValueError
        return message
    except (ValueError, KeyError, IndexError, TypeError, AttributeError):
        raise HTTPException(502, "模型接口未返回兼容的 Chat Completions 响应。") from None
