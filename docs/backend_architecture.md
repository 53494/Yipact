# 译拍即合 Yipact · 模块化后端架构与前后端契约（T1）

## 1. 背景与运行环境
- 项目根目录：`D:\Yipact`（产品中文名「译拍即合」，英文名「Yipact」）。
- 旧版原型已归档至 `D:\Yipact\legacy_relay\`（参考 `legacy_relay\agent.py` 中的 `Provider`、`submit_translation` 的 `segments: [{text, note}]` 翻译内容结构及 `SIDE_INTERPRETER` 逻辑）。
- 本机默认模型凭据位于根目录 `D:\Yipact\config.local.toml` 的 `[provider]`，严禁硬编码或向前端/错误响应回显 `api_key`。
- 运行环境：统一使用本机 `py -3`（Python 3.14，已预装 `fastapi`、`uvicorn`、`httpx`、`websockets`、`python-multipart`、`python-docx`），**不引入额外包管理工具或未安装第三方包**。测试命令：`py -3 -m unittest discover -s tests -v`。
- **工作范围边界**：后端任务仅创建/修改 `backend/**`、`tests/**`、`run.py`。严禁修改 `frontend/**`、`legacy_relay/**`、`AGENTS.md`、`config.local.toml`、`项目交接.md`。

## 2. 模块划分与文件清单

### 2.1 共享核心 `backend/core/`
- `backend/core/__init__.py`
- `backend/core/config.py`：
  - `LANGUAGES`：`zh` 简体中文、`zh-Hant` 繁體中文、`yue` 粤语、`en` English、`ja` 日本語、`ko` 한국어、`ar` العربية、`fr` Français、`de` Deutsch、`es` Español。
  - `load_default_provider()`：读取 `D:\Yipact\config.local.toml` 的 `[provider]`，不存在则返回空 `ProviderConfig()`。
- `backend/core/schemas.py`：
  - `ProviderConfig`（`base_url`、`model`、`api_key: SecretStr`，提供 `public(using_default: bool)` 脱敏输出）。
  - `DocRef`：`{"doc_id": str, "filename": str, "chunk_id": str, "excerpt": str}`。
  - `Segment`：`{"text": str, "note": str | None = None, "refs": list[DocRef] = []}`（沿用 `{text, note}` 结构，增加可选 `refs` 文档指引）。
  - `TranslationPayload`：`{"segments": list[Segment]}`。
  - REST 请求/响应 Pydantic 模型与输入校验（URL 规范化、非空校验、长度上限）。

### 2.2 会前文件解析与检索 `backend/document_rag/`
- `backend/document_rag/__init__.py`
- `backend/document_rag/parser.py`：
  - 解析 `.txt`、`.md`、`.csv`、`.json`、`.docx`（`python-docx` 或 stdlib `zipfile`+`xml`）及 `.pdf`（纯 Python 容错文本提取，扫描件/加密 PDF 优雅降级不报错）；单文件上限 10MB。
  - 按段落/窗口切分为切片（含 `chunk_id` 如 `c1`、`index`、`filename`、`text`）。
- `backend/document_rag/indexer.py`：
  - `DocumentStore`：支持会前预上传暂存（按 `owner_client_id` 管理与删除），创建会议时绑定 `doc_ids` 到 `meeting_code`，支持等待中/会议中追加上传绑定。
  - 会前解析上下文摘要：若传入已配置的 `ProviderConfig`，尝试用 LLM 提取简明会议文档摘要与关键词；未配置或调用失败时**必须优雅降级为本地规则提取摘要与关键词**，绝不阻塞上传或建会。
- `backend/document_rag/retriever.py`：
  - `DocumentRetriever`：纯 Python 中英文混合检索（词项 + 中文字符 bigram + BM25/TF-IDF），提供 `search(meeting_code, query, top_k=3)` 返回匹配切片与 `DocRef`，并提供 `get_meeting_overview(meeting_code)`。

### 2.3 翻译 Agent Loop `backend/translation_agent/`
- `backend/translation_agent/__init__.py`
- `backend/translation_agent/llm_client.py`：
  - 兼容 OpenAI `/chat/completions` 异步客户端（沿用 `ssl.create_default_context()`、连接重试、`api.deepseek.com` + `deepseek-flash` 禁用 thinking、友好中文 HTTPException）。
- `backend/translation_agent/prompts.py`：
  - 主翻译 System Prompt（沿用 `legacy_relay/agent.py` 口译规范，并说明当存在会前资料且发言涉及条款、报价、术语、日期或高语义指代时，先调 `search_meeting_docs` 检索，再通过 `submit_translation` 交付并在 `note`/`refs` 中附上文档指引）。
  - `TRANSLATION_TOOL`（`submit_translation`）和 `SEARCH_DOCS_TOOL`（`search_meeting_docs`）。
  - `SIDE_INTERPRETER` 私人语言顾问 Prompt。
- `backend/translation_agent/context_builder.py`：
  - 独立封装 `build_translation_messages(...)` 和 `build_side_messages(...)`，**专门按单个接收者视角构造发给 LLM 的上下文**，方便用户日后单独修改 context 结构。
- `backend/translation_agent/loop.py`：
  - `TranslationAgentLoop`：多步 Agent Loop（最多 5 轮 tool calling，含最多 3 次 `submit_translation` 格式修复重试）。
  - 处理 `search_meeting_docs` 工具调用 -> 执行 `DocumentRetriever.search(...)` -> 回传 `tool` 消息继续循环 -> 直至 `submit_translation` 成功交付。
  - 返回 `TranslationResult(segments, translation, refs, tool_trace)`。
- `backend/translation_agent/side_agent.py`：
  - 私人语义追问执行器（使用查看者自己的 `ProviderConfig`、语言、当前视角对话快照与会议文档概览）。

### 2.4 会话管理后端 `backend/session_service/`（与 Translation Agent Loop 严格解耦）
- `backend/session_service/__init__.py`
- `backend/session_service/models.py`：
  - `CanonicalMessage`：双工固定原文（`id`, `request_id`, `sender_client_id`, `sender_role`, `source_lang`, `original`, `created_at`）。
  - `TranslationView`：按**接收者 `client_id` 独立存储**的译文视图（`target_lang`, `status`: `"pending"|"translating"|"ready"|"failed"`, `translation`, `segments`, `refs`, `error`, `tool_trace`）。
  - `ParticipantState`：`client_id`, `role` (`"host"|"guest"`), `language`, `online`, `joined_at`。
  - `ActiveSession`：会话状态、双工消息、按 `[message_id][recipient_client_id]` 存储的独立译文视图、幂等表 `requests`、按 `client_id` 隔离的 `side_threads`。
  - `project_message(msg, viewer_client_id)` 与 `project_snapshot(...)`。
- `backend/session_service/connection_hub.py`：
  - 管理 `(meeting_code, client_id) -> WebSocket`；支持刷新页面时平滑替换旧连接而不销毁会话；支持定向单播 `send_to` 和会议广播 `broadcast`。
- `backend/session_service/session_manager.py`：
  - 由控制层唤起创建会话、绑定/更新参与者在线状态与语言。
  - 发送消息流程：幂等检查 `request_id` -> 写入 `CanonicalMessage` -> 为接收方建 `TranslationView(status="translating")`（若对方未入房则为 `"pending"`，入房后自动补译）-> 立即 WS 推送 `message.created` -> 启动异步后台任务调用 `TranslationAgentLoop`（**严格使用接收方自己的 `ProviderConfig`、接收方语言和接收方视角历史**）-> 成功后更新视图并 WS 推送 `message.translated` 给接收方及状态回执给发送方；失败则推送 `message.translation_failed`。
  - 实现 `retry_translation`、`open_side`、`follow_up_side`、`close_side`。

### 2.5 主控制后端 `backend/control_service/`
- `backend/control_service/__init__.py`
- `backend/control_service/meeting_code.py`：生成 9 位数字会议码（如 `482910374`，格式化 `482-910-374`，规范化去除连字符和空格，活跃期内唯一）。
- `backend/control_service/meeting_manager.py`：
  - 无登录态：按前端每标签页 `sessionStorage` 提供的 `X-Client-Id` 维护 `ClientProfile`（个人语言、个人独立 `ProviderConfig` 默认继承 `config.local.toml`、`active_meeting_code`）。刷新页面沿用同一 `X-Client-Id` 保持连接与会议；新标签页生成新 `X-Client-Id` 即视为新用户。
  - 实现 `create_meeting`（绑定 `doc_ids`、唤起 `session_service`、进入 `waiting`）、`join_meeting`（校验会议码与双人上限；同 `client_id` 幂等重入；新 `client_id` 加入后置为 `active` 并 WS 推送 `meeting.peer_joined`）、`leave_meeting`、`update_client_language`、`update_client_llm`。
  - 允许双方选择相同语言建会/入会以便测试。
- `backend/control_service/routes.py`：实现完整 REST + WebSocket 路由。

### 2.6 应用入口
- `backend/main.py`：组装 FastAPI 应用，注册 422 脱敏异常处理器，挂路由，若 `D:\Yipact\frontend` 存在则挂载 `/styles`、`/js` 并在 `GET /` 返回 `frontend/index.html`（`Cache-Control: no-store`）。
- `run.py`：一键启动 `backend.main:app`（`127.0.0.1:8765`）。

## 3. 前后端 API 与 WebSocket 契约

- 所有 HTTP 请求带 Header `X-Client-Id: <uuid>`（缺失返回 400）。
- `GET /api/bootstrap` -> `{"client_id": str, "languages": dict, "profile": {"language": str, "display_name": str, "llm": {"base_url": str, "model": str, "has_key": bool, "configured": bool, "using_default": bool}}, "active_meeting": null | {"code": str, "formatted_code": str, "status": "waiting"|"active", "role": "host"|"guest"}}`
- `PUT /api/client/language` Body: `{"language": str}` -> `profile`（若在会议中同步通知对方 `meeting.peer_status`）
- `PUT /api/client/llm` Body: `{"base_url": str, "model": str, "api_key"?: str}` 或 `{"use_default": true}` -> `profile`
- `POST /api/documents/upload` (`multipart/form-data`: `file`, 可选 `meeting_code`) -> `{"doc_id": str, "filename": str, "size_bytes": int, "status": "ready", "chunk_count": int, "summary": str, "keywords": list[str]}`
- `DELETE /api/documents/{doc_id}` -> `{"deleted": true, "doc_id": str}`
- `GET /api/meetings/{code}/documents` -> `{"documents": [...]}`
- `POST /api/meetings` Body: `{"language"?: str, "title"?: str, "doc_ids"?: list[str]}` -> 完整会议快照 `{"code", "formatted_code", "title", "status", "role", "me", "peer", "documents", "messages"}`
- `POST /api/meetings/join` Body: `{"code": str, "language"?: str}` -> 完整会议快照（不存在 404，已满 409）
- `GET /api/meetings/{code}` -> 完整会议快照（非成员 403）
- `POST /api/meetings/{code}/leave` -> `{"left": true, "code": str}`
- `POST /api/sessions/{code}/messages` Body: `{"text": str, "request_id": "<uuid>"}` -> `{"message": <视角投影消息>}`
- `POST /api/sessions/{code}/messages/{message_id}/retry` -> `{"message": <视角投影消息>}`
- `POST /api/sessions/{code}/side` Body: `{"message_id": str, "view": "original"|"translation", "selection": str, "selection_start"?: int}` -> `{"side_id": str, "reply": str}`
- `POST /api/sessions/{code}/side/{side_id}` Body: `{"text": str}` -> `{"side_id": str, "reply": str}`
- `DELETE /api/sessions/{code}/side/{side_id}` -> `{"closed": true}`
- 视角投影消息结构：
  ```json
  {
    "id": "...", "request_id": "...", "is_mine": true, "sender_role": "host",
    "source_lang": "zh", "target_lang": "en",
    "original": "...", "translation": "...",
    "segments": [{"text": "...", "note": null, "refs": []}],
    "refs": [],
    "translation_status": "pending|translating|ready|failed",
    "translation_error": null,
    "created_at": "..."
  }
  ```
- WebSocket `/ws/sessions/{code}?client_id=<uuid>`：消息格式 `{"type": "...", "payload": {...}}`
  - 事件：`session.snapshot`, `meeting.peer_joined`, `meeting.peer_status`, `meeting.ended`, `document.added`, `message.created`, `message.translated`, `message.translation_failed`, `pong`（响应客户端 `{"type": "ping"}`）。
