# 译拍即合 Yipact · v2 升级架构与前后端共享契约

本文档为 v2 升级的前后端统一契约（基于 v1 `docs/backend_architecture.md` 增量演进）。所有后端（Codex）与前端（Antigravity Neon High 子 Agent）必须严格遵循以下字段名、接口路径、事件格式和文件边界。

---

## 1. 模块划分与文件修改边界

### 1.1 后端可修改/新增范围（仅由 Codex 负责）
- `backend/core/schemas.py`：扩展 `Segment`（新增 `kind`）、新增 `MessageInsights`、`MemoData`、`MemoUpdate`、`MemoAssistRequest`、`MemoExportRequest`、`FeedbackCreate`、`FeedbackReceipt`，扩展 `TranslationPayload`、`ProjectedMessage`、`Snapshot`。
- `backend/translation_agent/corpus_loader.py`（**新建**）：加载 `D:\Yipact\语料\连续对话.csv`（相对项目根 `语料/连续对话.csv`）并构建结构化 few-shot 参考样例，同时内置 1 条带会前资料引用的示范样例。
- `backend/translation_agent/prompts.py`：升级 `INTERPRETER` 提示词与 `TRANSLATION_TOOL` schema，明确 `segments[].kind` 与 `insights` 四维备注输出规范。
- `backend/translation_agent/context_builder.py`：将 `corpus_loader` 的参考语料注入翻译请求的 context 中，保持清晰解耦以便后续自由调整。
- `backend/translation_agent/loop.py`：`TranslationResult` 新增 `insights`，校验并归一化 `segments[].kind` 与 `insights`。
- `backend/translation_agent/memo_agent.py`（**新建**）：负责「AI 整理当前对话进度写入备忘录」Agent。
- `backend/session_service/memo_exporter.py`（**新建**）：将 Markdown 渲染导出为 `.txt`、`.docx`（使用已安装的 `python-docx`）、`.pdf`（使用已安装的 `pymupdf` / `fitz`，支持中文字体无乱码）。
- `backend/session_service/models.py`、`backend/session_service/session_manager.py`：
  - `TranslationView` 增加 `insights: MessageInsights`；`project_message` 透出 `insights`。
  - `ActiveSession` 按 `client_id` 私有维护 `memos: dict[str, MemoState]`；`project_snapshot` 透出当前 `viewer` 的 `memo`。
  - `SessionManager` 新增 `get_memo`、`update_memo`、`ai_assist_memo`、`export_memo`。
- `backend/feedback_service/`（**新建独立目录**）：
  - `backend/feedback_service/__init__.py`
  - `backend/feedback_service/store.py`：将用户反馈（内容 + 联系邮箱 + 元信息）线程安全地追加写入 `data/feedback.jsonl`（自动创建 `data/` 目录）。
- `backend/control_service/routes.py`、`backend/main.py`：挂载备忘录与反馈意见 REST 接口，注入 `memo_agent`、`memo_exporter`、`feedback_store`。
- `tests/`：更新并新增单元测试（覆盖新翻译 schema/语料加载/insights 清洗、备忘录读写与 AI 整理、txt/docx/pdf 真实二进制导出校验、反馈意见持久化落盘）。

### 1.2 前端可修改/新增范围（仅由前端子 Agent 负责）
- `frontend/index.html`：引入新样式（如 `styles/memo.css`）。
- `frontend/styles/tokens.css`：新增完整浅色/深色（`[data-theme="dark"]`）主题设计 Token，新增三类片段标注样式变量（专业词加粗、短语虚线下划线、资料引用荧光黄）与 60/40 分栏变量。
- `frontend/styles/home.css`、`frontend/styles/chat.css`、`frontend/styles/animations.css`、`frontend/styles/memo.css`（**新建**）。
- `frontend/js/icons.js`：补充主题、语言、反馈、备注四维图标、知乎式编辑器工具栏图标、导出/AI 整理图标。
- `frontend/js/state.js`：增加主题状态（`light` / `dark` / `system` + `localStorage` 持久化 + `matchMedia` 监听）、当前会议 `memo` 状态、当前悬停高亮的 `activeInsightMessageId`。
- `frontend/js/api.js`：新增备忘录读写/AI 整理/导出下载 API、反馈提交 API。
- `frontend/js/ui_language.js`（**新建**）：独立的「语言切换」按钮与苹果风弹出选择器组件（在首页、等待页、会议页复用）。
- `frontend/js/ui_settings.js`：移除语言选择；Level 1 改为「主题切换（浅色/深色/跟随系统）」+「翻译模型与 API 配置（二级滑入）」+「意见反馈（二级滑入：反馈内容 + 联系邮箱）」。
- `frontend/js/ui_memo.js`（**新建**）：知乎式实时渲染 Markdown 备忘录组件（顶部精简格式工具栏 + 实时所见即所得/源码切换 + 自动防抖保存 + AI 一键整理进度 + TXT/Word/PDF 导出）。
- `frontend/js/ui_chat.js`、`frontend/js/ui_home.js`、`frontend/js/main.js`：重构会议页为左 60% 对话 + 右 40%（上备注栏 + 下备忘录），实现左侧译文三类标注渲染、悬停气泡联动右侧备注滚动高亮、点击推荐问题一键发起「问问 AI」。

---

## 2. 翻译 Agent 输出结构升级契约

### 2.1 `Segment`（句内标注）
```json
{
  "text": "HS编码",
  "kind": "term",
  "note": "HS 商品编码：用于海关商品归类的国际统一编码。",
  "refs": []
}
```
- `kind` 枚举（默认 `"plain"`）：
  - `"plain"`：普通文本，`note` 为 `null`，`refs` 为 `[]`。
  - `"term"`：专业词汇。前端**加粗**展示，悬停或点击展示 `note`（专业术语解释）。
  - `"phrase"`：特殊短语/高语义表达。前端**虚线下划线**展示，点击展示 `note`（表达解释）。
  - `"doc_ref"`：会前资料引用片段。前端**黄色荧光高亮**展示，片段保持简短精炼（建议 4–20 字/词，禁止整句变黄），携带 `refs: DocRef[]` 与可选 `note`。
- 后端归一化兜底规则：
  - 若 `kind == "plain"` 且 `refs` 非空 → 自动归为 `"doc_ref"`。
  - 若 `kind == "plain"` 且 `note` 非空 → 自动归为 `"phrase"`。
  - 所有 `segments[i].text` 拼接必须构成完整、标点与空格完整的译文。

### 2.2 `MessageInsights`（句级四维备注，用于右上角备注栏）
```json
{
  "subtext": "买方希望在正式下单前先让工厂免费锁定产能，把审批延迟成本转移给卖方。",
  "risk": "若 PO 或定金尚未确认，预留产能可能挤占其他订单，并留下取消损失。",
  "suggested_questions": [
    "我应要求客户在什么日期前提供PO、定金和取消承诺？"
  ],
  "uncertainty": "定金是否已付、产能需预留多久及取消补偿机制均未明确。"
}
```
- 后端清洗规则：
  - `subtext` / `risk` / `uncertainty`：若为 `""`、空白、`"none"`、`"None"`、`"null"`、`"无"`、`"N/A"`、`"暂无"`，统一归一化为 `null`。
  - `suggested_questions`：过滤空项及上述占位词，最多保留 3 条；无推荐问题时为 `[]`。
  - 对于普通寒暄/衔接句，允许四个字段全部为 `null` / `[]`（前端完全不渲染该消息的备注卡片）。

### 2.3 `TranslationPayload`（`submit_translation` 工具入参）
```json
{
  "segments": [ ... ],
  "insights": {
    "subtext": null,
    "risk": null,
    "suggested_questions": [],
    "uncertainty": null
  }
}
```

### 2.4 `ProjectedMessage`（消息投影扩展）
在 v1 字段基础上新增：
- `insights`: `MessageInsights | null`（仅接收方可见且 `translation_status == "ready"` 时返回实际对象，发送方视角或未完成时为 `null`）。

### 2.5 语料加载规范 (`backend/translation_agent/corpus_loader.py`)
- 从 `PROJECT_ROOT / "语料" / "连续对话.csv"` 读取全部对话（当前 15 行），解析字段：
  - `对话编号`, `主题`, `轮次`, `角色`, `原文语言`, `消息原文`, `自然翻译`, `专业术语高光片段（黄色）`, `专业术语悬浮解释`, `虚线下划线表达片段`, `点击后的表达解释`, `言外之意或交易风险`, `推荐的问问AI问题`, `不确定项提醒`。
- 注意：CSV 中「专业术语高光片段（黄色）」在 v2 界面规范中已统一映射为 **`kind: "term"`（专业词汇加粗）**；「虚线下划线表达片段」映射为 **`kind: "phrase"`（虚线下划线）**；**黄色荧光（`kind: "doc_ref"`）专用于会前上传资料引用**。
- 构造 few-shot 参考样例时，除载入 `连续对话.csv` 全部对话外，额外构造 **1 条标准会前资料引用样例**（例如会前资料 `quote_2026.txt` 写明「MOQ 500 pcs，报价 FOB 深圳 $12.5/pcs，付款 30% 定金 + 70% 见提单复印件」，客户发 `"Can we do 300 pcs at the quoted price?"`，示范先调用 `search_meeting_docs` 再只给简短片段 `"300件"` / `"报价"` 标 `kind: "doc_ref"` 并附 `refs` 及对应 `insights`）。

---

## 3. 私人备忘录与导出契约

### 3.1 数据模型与快照扩展
- 每位参会者在每场会议中拥有**私有备忘录**（按 `client_id` 隔离，对方不可见，刷新网页保留）。
- `MemoData`：
  ```json
  {
    "content": "# 客户跟进备忘录\n\n- 已确认：...",
    "updated_at": "2026-11-30T14:30:00+00:00"
  }
  ```
- `Snapshot`（`GET /api/meetings/{code}` 及 WS `session.snapshot`）新增字段：
  - `memo`: `MemoData`

### 3.2 备忘录 REST 接口（均需 `X-Client-Id` 且为会议成员）
1. **`GET /api/sessions/{code}/memo`**
   - 返回：`MemoData`
2. **`PUT /api/sessions/{code}/memo`**
   - 请求体：`{"content": "<markdown text, max 100000 chars>"}`
   - 返回：`MemoData`
3. **`POST /api/sessions/{code}/memo/ai-assist`**
   - 请求体：`{"current_content": "<可选，前端最新草稿>", "instruction": "<可选补充指令，如整理当前沟通进度与待办>"}`
   - 行为：若提供 `current_content` 先同步；调用当前用户的 `ProviderConfig` 与 `memo_agent`，结合会议对话历史、会前资料概览及现有备忘录，生成/增量更新结构化 Markdown（保留用户已手动记录的关键信息），存入会话并返回更新后的 `MemoData`。
4. **`POST /api/sessions/{code}/memo/export`**
   - 请求体：`{"format": "txt" | "docx" | "pdf", "content": "<可选，若传入则按最新内容导出并同步保存>", "filename": "<可选基础文件名，不含扩展名>"}`
   - 返回：二进制文件流（`Response`）：
     - `txt`: `text/plain; charset=utf-8`
     - `docx`: `application/vnd.openxmlformats-officedocument.wordprocessingml.document`
     - `pdf`: `application/pdf`
     - Header 包含 `Content-Disposition: attachment; filename="memo.<ext>"; filename*=UTF-8''<url-encoded-name>.<ext>`。
   - **PDF 中文渲染硬性要求**：使用 `pymupdf`（`fitz`）渲染 HTML/Markdown，优先加载 Windows 中文字体（如 `C:\Windows\Fonts\msyh.ttc` / `simhei.ttf` / `simsun.ttc`）或 `pymupdf` 内置 CJK 字体，确保中文标题、加粗、列表、引用、代码块全部清晰显示且**绝不出现方块乱码**。

---

## 4. 意见反馈持久化契约

### 4.1 `POST /api/feedback`
- 请求头：`X-Client-Id: <uuid>`（无需处于会议中）
- 请求体：
  ```json
  {
    "content": "希望支持导出会议双语记录。",
    "email": "user@example.com",
    "meta": {
      "page": "home",
      "theme": "light",
      "language": "zh"
    }
  }
  ```
  - `content`：必填，去除首尾空白后 1–4000 字符。
  - `email`：必填，校验基本合法邮箱格式（包含 `@` 与有效域名，最长 254 字符）。
  - `meta`：可选 dict，默认 `{}`。
- 持久化存储：追加写入 `PROJECT_ROOT / "data" / "feedback.jsonl"`（自动建目录，UTF-8，每条一行 JSON：`{id, created_at, client_id, email, content, meta}`）。
- 响应（201 / 200）：
  ```json
  {
    "id": "<uuid>",
    "created_at": "2026-11-30T14:35:00+00:00",
    "saved": true
  }
  ```

---

## 5. 前端页面与交互验收要点

1. **首页 & 等待页 & 会议页顶部栏**：
   - 「语言切换」为独立按钮，点开直接切换当前语言，不再出现在「设置」弹窗中。
   - 「设置」弹窗包含：主题切换（浅色 / 深色 / 跟随系统）、个人翻译模型（二级滑入）、意见反馈（二级滑入，含反馈内容 + 联系邮箱，提交到 `POST /api/feedback`）。
2. **会议对话页 60% / 40% 双栏布局**：
   - 左栏 60%：Telegram 风格对话流 + 底部输入框；接收方译文片段按 `kind` 精确渲染（`term` 加粗 + 悬浮解释、`phrase` 虚线下划线 + 点击解释、`doc_ref` 黄色荧光高亮 + 点击资料摘录）。
   - 右栏 40% 上半：右上「备注栏」，逐条渲染含非空 `insights` 的消息卡片（四项：潜台词、风险提示、推荐的问问 AI 问题、不确定项提醒；空项不渲染）。
   - **悬停联动**：鼠标划过左侧某条翻译消息时，右上备注栏自动平滑滚动并高亮对应的那张备注卡片；点击推荐问题可直接唤起「问问 AI」抽屉并发送该问题。
   - 右栏 40% 下半：右下「用户备忘录」，知乎风格实时渲染 Markdown 编辑器（格式工具栏 + 实时排版 + Markdown 源码切换 + 自动保存 + AI 一键整理进度 + 导出 TXT / Word / PDF）。
3. **深色/浅色主题全覆盖**：
   - 切换浅色、深色、跟随系统均实时生效且刷新保持，所有页面、双栏面板、备注卡片、备忘录编辑器与弹窗在两种主题下视觉均精致协调。
