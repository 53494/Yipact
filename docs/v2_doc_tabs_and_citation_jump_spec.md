# 译拍即合 Yipact · 会议资料阅读与译文引用定位规范（[T4]）

本文档定义「译拍即合 Yipact」新功能模块的设计抽象、前后端共享契约与验收标准。请严格遵循模块化分层设计，**不要破坏现有 45 项测试及 `[T3]` 已完成的所有三卡可拖拽布局、术语悬浮、四维备注与备忘录高亮导出功能**。

---

## 一、功能目标与模块抽象

1. **右上角卡片升级为 VSCode 风格多标签页工作区**：
   - 第一个标签固定为 **「备注」**（不可关闭，承载原有的潜台词/风险提示/推荐追问/不确定项提醒，保留左侧气泡悬停联动）。
   - 当前会议已加载的全部「会议资料」自动作为**只读文件标签页**紧跟其后排列（类似 VSCode 顶部文件标签栏：文件类型微图标 + 文件名 + 激活态上浮融接正文 + 横向可滚动不挤爆顶栏）。
   - 点击任意会议资料标签，右上角正文区域即切换为该文档的**只读渲染视图**（无需编辑功能），显示文件名、类型及该格式的原稿视图。
   - 会中通过顶部「会议资料」抽屉上传新资料（收到 `document.added`）或删除资料时，标签栏实时同步增删。
2. **译文资料引用点击 → 右上角自动切页并精准定位高亮**：
   - 当译文中存在命中会前资料的黄色荧光高亮片段（`kind === "doc_ref"`）或消息级 `refs` 出处项时，用户**点击该黄色高亮片段**（或引用出处项），右上角面板立即：
     1. 自动切换到被引用文件对应的标签页（若当前文档全文尚未拉取则懒加载并缓存）；
     2. 定位到被引用的 PDF 页面、表格单元格或正文段落；
     3. 对文档中被命中的精确原文施加醒目的黄色荧光高亮与一次柔和脉动提示，同时在面包屑条显示「已定位至第 X–Y 行 · 引用出处」及「返回备注」快捷按钮。

### 新增独立模块清单（高内聚、低耦合）
- **后端新建**：
  - `backend/document_rag/viewer.py`：独立的只读文档视图构建器与引用锚点定位器（`build_document_view`、`resolve_ref_anchor`）。
- **后端增量修改**：
  - `backend/document_rag/parser.py`：保留完整规范化文本、行数组与每个 `Chunk` 的精确行号/字符偏移（`start_line`, `end_line`, `start_offset`, `end_offset`）；若为 `.pdf` 可优先借助已安装的 `pymupdf`（失败或不可用时回退现有轻量解析器，保持原有 PDF 测试 100% 兼容）。
  - `backend/document_rag/indexer.py`：`Document` 保存规范化全文 `full_text`、行信息及文件类型 `file_type`，`DocumentStore` 增加按 `meeting_code + doc_id` 读取文档的方法（校验会议归属）。
  - `backend/document_rag/retriever.py`：在 `search()` 返回的 `DocRef` 及新增的 `enrich_ref(meeting_code, ref)` 中自动调用 `viewer.resolve_ref_anchor()` 填充精准位置锚点。
  - `backend/core/schemas.py`：向后兼容地扩展 `DocRef`（新增可选锚点字段），新增只读文档预览响应模型 `DocumentLine`、`DocumentChunkRange`、`DocumentView`。
  - `backend/translation_agent/loop.py`：校验 `submit_translation` 中的 `refs` 后，通过 `retriever.enrich_ref()` 为每个 `ref` 补全精准的 `start_line`、`end_line`、`start_offset`、`end_offset`、`matched_text`（LLM 工具入参本身仍只需提交轻量的 `doc_id`/`filename`/`chunk_id`/`excerpt`，零额外幻觉负担！）。
  - `backend/control_service/routes.py`：新增 `GET /api/meetings/{code}/documents/{doc_id}/content`。
- **前端新建**：
  - `frontend/js/ui_right_tabs.js`：右上角 VSCode 风格标签页栏与视图切换状态机（管理「备注」固定标签 + 动态会议资料标签 + 活动标签切换 + 滚轮横向滚动 + 引用跳转调度）。
  - `frontend/js/ui_doc_viewer.js`：独立只读会议资料渲染器（按文件类型渲染，接收统一引用位置，并提供高亮、重新居中和返回备注）。
  - `frontend/styles/doc_viewer.css`：VSCode 风格标签栏（融入项目 Google 白底 + 四色微点缀 + Apple 质感 + 深色模式全适配）与只读文档阅读器样式。
- **前端增量修改**：
  - `frontend/index.html`：引入 `/styles/doc_viewer.css`。
  - `frontend/js/api.js`：新增 `fetchDocumentContent(code, docId)`。
  - `frontend/js/icons.js`：按需补充文件类型微图标（如 CSV 表格、PDF/DOCX/MD/TXT 标识、定位靶心/返回图标等，均带默认尺寸与 `yipact-icon` 类）。
  - `frontend/js/ui_chat.js`、`frontend/styles/chat.css`：接入 `ui_right_tabs.js` 与 `ui_doc_viewer.js`；点击左侧 `.seg-doc-ref` 或引用出处时触发右上角自动切换文件标签并精准定位高亮（窄屏 `< 960px` 同步切至对应视图）。

---

## 二、后端接口与数据结构精确契约

### 2.1 `DocRef` 扩展（100% 向后兼容）
```python
class DocRef(Schema):
    doc_id: ShortText
    filename: ShortText
    chunk_id: ShortText
    excerpt: str = Field(min_length=1, max_length=1000)
    # 以下字段全部可选、默认 None，不要求 LLM 填写，由后端 retriever.enrich_ref 自动回填
    start_line: int | None = Field(default=None, ge=1)
    end_line: int | None = Field(default=None, ge=1)
    start_offset: int | None = Field(default=None, ge=0)
    end_offset: int | None = Field(default=None, ge=0)
    matched_text: str | None = Field(default=None, max_length=1000)
```
- **注意 LLM Tool Schema**：发送给模型的 `TRANSLATION_TOOL` Schema 里，仍保持精简（不必把 `start_line` 等位置字段暴露给 LLM 填写，或即使存在也设为可选并在后端以服务端 `viewer.resolve_ref_anchor` 计算结果为准覆盖，杜绝 LLM 编造行号！）。

### 2.2 `resolve_ref_anchor(doc, chunk_id, excerpt)` 精准定位算法规范
在 `backend/document_rag/viewer.py` 中实现多级稳健定位：
1. 先按 `chunk_id` 找到目标 `Chunk`（若找不到则扫描整篇 `doc.full_text`）。
2. 在目标 `Chunk` 的原文范围内定位 `excerpt`：
   - **L1 精确子串匹配**：直接查找 `excerpt` 在 `chunk.text` 中的位置，换算为相对 `full_text` 的 `[start_offset, end_offset)` 与 1-based `[start_line, end_line]`，`matched_text = exact_substring`。
   - **L2 空白归一化匹配**：忽略连续空白/换行差异进行正则/归一化匹配，映射回原文真实起止字符与行号。
   - **L3 关键词/核心子句回退**：当 LLM 摘录了极短片段或略微改写标点时，取 `excerpt` 中最长的有效词组/关键词在 `chunk.text` 中寻找最佳覆盖区间（按 token 命中密度定位最佳 1–3 行），算出精确 `start_line..end_line` 与 `matched_text`。
   - **L4 兜底**：使用目标 `chunk` 自身的 `start_line..end_line`、`start_offset..end_offset` 及首行有效文本，确保**永远不会定位失败或越界**。

### 2.3 只读文档预览接口：`GET /api/meetings/{code}/documents/{doc_id}/content`
- 鉴权：需携带有效 `X-Client-Id`，且为会议 `code` 的成员；且 `doc_id` 必须属于会议 `code`（否则 404）。
- 响应结构（`DocumentView`）：
  ```json
  {
    "doc_id": "uuid",
    "filename": "quote_2026.txt",
    "file_type": "txt",
    "size_bytes": 248,
    "summary": "2026 外贸报价单...",
    "keywords": ["MOQ", "500 pcs", "FOB"],
    "line_count": 6,
    "full_text": "2026 外贸报价单...",
    "lines": [
      { "line_no": 1, "text": "2026 外贸报价单（测试资料）", "start_offset": 0, "end_offset": 15 },
      { "line_no": 2, "text": "产品名称：工业智能温控阀 V2", "start_offset": 16, "end_offset": 30 }
    ],
    "chunks": [
      { "chunk_id": "c1", "start_line": 1, "end_line": 6, "start_offset": 0, "end_offset": 140 }
    ],
    "csv_headers": null
  }
  ```
  - 说明：
    - `file_type`：去掉点的小写扩展名（`txt` / `md` / `csv` / `json` / `docx` / `pdf`）。
    - `.csv` 文件可在 `lines` 保留按行可读文本（`col1 | col2 | ...`）的同时，可选附带 `csv_headers` 与 `csv_rows`（或让前端直接解析带行号的表格行），确保既美观又严格对齐 `line_no`！
    - 不可提取文字的扫描版/加密 PDF：`line_count = 0`，`lines = []`，前端优雅展示「该 PDF 未提取到可选文字（可能是扫描件或已加密）」。

---

## 三、前端交互与视觉打磨要求

1. **右上角 VSCode 风格标签栏（`ui_right_tabs.js` + `doc_viewer.css`）**：
   - 替换原 `.insights-topbar` 为整洁的顶部标签条（高度约 38–40px，完美融合在右上圆角工作卡片顶部，视觉风格参考用户提供的 VSCode 标签截图，但适配 Yipact 的 Google 轻盈浅色/深色主题）：
     - 固定标签 1：`备注`（指南针图标 + 数量角标，激活态白底/卡片底与正文无缝融合，顶部带细微 Google 蓝/琥珀强调线）。
     - 动态文件标签：`会议资料` 列表中的每个文件自动显示为一个只读文件标签（带扩展名色标小图标 + 截断友好文件名 + 悬浮展示完整文件名；不含关闭删除按钮，因为资料管理统一由顶部「会议资料」抽屉负责）。
     - 标签较多时支持鼠标滚轮横向滚动 + 极细隐藏式滚动条；右侧可留一个轻量「+」小图标按钮快速打开「会议资料」上传抽屉。
2. **只读文档阅读器（`ui_doc_viewer.js`）**：
   - 标题栏显示文件名、格式和「返回备注」。从引用跳转后显示对应页、行或引用位置，支持重新居中。
   - PDF 按原页绘制，提供缩放、翻页和文字层。扫描件可以阅读；可检索内容来自文件已有的文字层。
   - DOCX 按段落、标题、列表和表格排版，保留支持的文字样式、合并单元格和内嵌图片。CSV 按单元格显示，保留引号内的逗号和换行。Markdown 渲染排版，TXT 按正文阅读，JSON 保留缩进。
   - 索引与预览共用同一份规范化文本坐标。字符偏移按 Unicode 码点计算，区间为左闭右开。PDF 位置映射为页和文字框，Word 图片占用零个文本字符，CSV 引用按行与单元格映射。
   - 会议成员按需请求文档的 `/content` 与 `/original`。原始文件、页面坐标和图片不进入模型上下文或会议快照。缺少 `preview` 的历史资料继续使用原先的文字索引。
3. **左侧译文引用 ↔ 右上角文件跳转闭环（`ui_chat.js`）**：
   - 用户点击左侧译文中的黄色荧光高亮片段（`.seg-doc-ref`）时：
     - 立即调用右上角工作区的 `openDocumentRef(ref)`（取 `seg.refs[0]`），自动切到对应文件标签页并精准滚动高亮该条款！
     - 同时左侧的展开注解卡片保持兼容：若 `seg` 有 `note` 或多个 `refs`，注解卡片内每个出处条目也提供一个「定位到原文」点击动作，点击同样跳转到右上角对应文件与引用位置。
   - 用户点击左侧消息气泡下方已有的资料引用药丸（如有）时，也可直接定位到右上角对应文档。
   - 当用户鼠标悬停左侧普通翻译气泡时：
     - 若右上角当前停留在「备注」标签，照旧平滑滚动高亮对应备注卡片；
     - 若右上角当前正在阅读某个会议资料标签，**不强行切走用户的阅读画面**，而是给「备注」标签柔和闪烁一下提示态，点击「备注」标签即可立刻切回并定位到对应备注。
4. **深色模式 & 窄屏响应式**：
   - 标签栏、激活标签融接边框、定位条、高亮 `<mark class="doc-ref-hit">` 均在浅色/深色模式下保持高对比度与精致质感。
   - 窄屏（`< 960px`）点击译文黄色引用时，自动切至顶部「备注/资料」Tab 并展示对应文件定位高亮。

---

## 四、验收标准

1. **后端自动化测试**：
   - 运行 `C:\Users\ASUS\AppData\Local\Python\pythoncore-3.14-64\python.exe -m unittest discover -s tests -v`，原有 45 项 + 新增测试全部通过，覆盖：
     - `parser.py` 精确行号/字符偏移切分（含 txt/md/csv/json/docx/pdf）；
     - `viewer.py` `resolve_ref_anchor` 四级定位（精确匹配、空白归一化、子句回退、chunk 兜底）；
     - `GET /api/meetings/{code}/documents/{doc_id}/content` 成员鉴权、跨会议隔离（404）、完整结构返回；
     - `TranslationAgentLoop` 翻译命中会前资料后，返回的 `DocRef` 自动带有精准 `start_line`、`end_line`、`matched_text`。
2. **前端静态与真实浏览器验收**：
   - `frontend/js/*.js` 全部通过 `node --check`，所有 CSS 括号平衡，新增图标全部在 `icons.js` 定义且尺寸受控。
   - 强烈建议起一个独立测试端口实例跑一次真实浏览器（Playwright / 无头浏览器）验证：上传 2 份不同格式资料（如 `.txt` 报价单 + `.csv` 表格），验证右上角出现「备注 + 2 个文件标签」、点击切换只读渲染正常、点击译文黄色高亮后右上角自动切到目标文件并滚动高亮精确引用行，浅色/深色模式均无样式错位与控制台报错。
3. 完成后汇报：新增与修改文件清单、单测结果及浏览器端到端验证结果。
