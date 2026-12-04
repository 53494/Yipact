# 译拍即合 Yipact · v2 实测缺陷修复与翻译上下文工程升级规范（[T3]）

用户已在真实浏览器中完成双页签联调并反馈了以下前端与后端问题，且明确指定**本次全部前后端修复均由本机 Codex 统一完成并验证**。请逐项彻底修复，保持代码模块化与高可维护性。

---

## 一、前端缺陷修复与交互升级（详细精确要求）

### 1.1 修复术语悬停出现重复原生浏览器提示框（图一 Bug）
- **根因定位**：`frontend/js/ui_chat.js`（约第 1247 行）在 `.seg-term` 元素上设置了 `termEl.title = seg.note ? ...`，导致鼠标悬停专业词汇时，上方弹出自定义毛玻璃卡片「专业术语解释」，鼠标下方同时出现浏览器原生灰框小字 `专业术语: PO ...`。同理第 1288 行给 `.seg-phrase` / `.seg-doc-ref` 设置了 `btn.title`。
- **修改要求**：
  - 删除 `frontend/js/ui_chat.js` 中 `.seg-term` 的 `termEl.title`（以及 `.seg-phrase` / `.seg-doc-ref` 的 `btn.title`），避免任何浏览器原生提示框与自定义浮窗/注解卡片冲突重叠。
  - 可保留 `aria-label` 照顾无障碍访问，**禁止设置 `title` 属性**。

### 1.2 修复右侧「备注」卡片内容被压扁隐藏的致命 Flexbox Bug（图二 Bug）
- **根因定位**：`frontend/styles/chat.css` 中 `.insights-list` 为 `display: flex; flex-direction: column; overflow-y: auto;`，但其子项 `.insight-card` **缺少 `flex-shrink: 0;`** 且设置了 `overflow: hidden;`。当消息较多时，Flexbox 将所有 `.insight-card` 压扁至仅剩约 36px 标题行，导致 `.insight-card-body`（潜台词、风险提示、推荐的问问 AI 问题、不确定项提醒）被完全裁切不可见！
- **修改要求**：
  - 为 `.insight-card` 显式增加 `flex-shrink: 0;`，确保每张备注卡片按自身真实内容高度完整展开，由 `.insights-list` 纵向平滑滚动。
  - 同时确认：若某条消息的 `insights` 四个维度全部为空（`subtext`/`risk`/`uncertainty` 全为 `null` 且 `suggested_questions` 为 `[]`），`renderInsightsPanel()` **绝对不渲染**该消息的备注卡片，也不给左侧对应气泡加「查看备注」徽章。

### 1.3 重构会议页 60:40 / 上下可拖拽分栏 + 明确三区域视觉边界（图二 Bug）
- **现有问题**：左对话、右上备注、右下备忘录之间仅靠极细线条分隔，左右显得生硬割裂、三块区域边界不清晰，且无法手动调整宽度和高度。
- **视觉升级（严格延续 Google 浅色白底 + 四色克制点缀 + Apple 空间层级 + 深色模式全适配）**：
  - 桌面端（`>= 960px`）将 `.chat-view` 整体底板设为柔和画布底色（如浅色 `--bg-workspace: #eef2f7` / 深色 `--bg-workspace: #0b0f16`），内留适当外边距（如 `10px`），让三个区域分别呈现为**三张独立圆角工作卡片**（`border-radius: 16px`、`background: var(--bg-elevated)`、清晰的 `1px solid var(--border-subtle)` 描边与轻盈层级阴影）：
    1. **左侧「对话」卡片**：柔和点阵聊天底纹 + 顶部微蓝强调条/标识（Google Blue `#4285F4`）
    2. **右上「备注」卡片**：独立圆角卡片 + 顶部微琥珀/红强调标识（`#FBBC05` / `#EA4335`），清晰标示「备注 · 潜台词与风险」
    3. **右下「备忘录」卡片**：独立圆角卡片 + 顶部微绿强调标识（Google Green `#34A853`），与右上备注卡片之间有明显视觉间距与拖拽槽
  - 右栏顶栏（会议码、会议资料、独立语言切换、设置、退出）保持整洁吸顶，与下方右上「备注」卡片、右下「备忘录」卡片层次分明、比例协调。
- **可拖拽调整宽高（桌面端 `>= 960px`）**：
  - **左右垂直分割条**（位于左对话卡片与右侧工作栏之间，宽度约 `10px–12px` 槽位，中间放极简 Apple 胶囊抓手，光标 `col-resize`）：
    - 默认比例：`60%` 左 : `40%` 右。
    - 最小宽度硬保护：左侧对话栏 `min-width >= 380px`，右侧工作栏 `min-width >= 320px`（在较小桌面屏按视口动态夹紧防止溢出）。
  - **右栏上下水平分割条**（位于右上「备注」卡片与右下「备忘录」卡片之间，高度约 `10px–12px` 槽位，中间放极简水平胶囊抓手，光标 `row-resize`）：
    - 默认比例：`50%` 上 : `50%` 下。
    - 最小高度硬保护：右上备注栏 `min-height >= 150px`，右下备忘录栏 `min-height >= 190px`。
  - **交互打磨**：
    - 使用 Pointer Events (`pointerdown` + `setPointerCapture` + `pointermove` + `pointerup`) 实现零卡顿跟手拖拽；拖拽中为 `body` 加状态类禁用误选文本、胶囊抓手柔和亮起 Google 蓝。
    - **双击分割条**一键恢复默认比例（60:40 / 50:50）。
    - 将用户调好的左右比例与上下比例持久化到 `localStorage`（如 `yipact_split_left_ratio`、`yipact_split_top_ratio`），刷新页面保持用户习惯；窗口 resize 时自动按最小尺寸重新夹紧。
    - 窄屏（`< 960px`）隐藏拖拽分割条，保持原有三段 Tab 切换体验。

### 1.4 备忘录新增「荧光高亮」功能（前后端贯通）
- **前端（`frontend/js/ui_memo.js`、`frontend/styles/memo.css`、`frontend/js/icons.js`、`frontend/styles/tokens.css`）**：
  - 在知乎式格式工具栏中新增「荧光高亮」按钮（在加粗/斜体旁边，配荧光笔 SVG 图标，选中高亮文本时按钮呈激活态）。
  - 支持在实时渲染模式下选中文本点击按钮添加/取消 `<mark class="memo-highlight">...</mark>` 荧光高亮（浅色模式柔和荧光黄背景 `#fef08a` + 深墨字色，深色模式暖琥珀半透明背景 + 高对比浅字色）。
  - 双向 Markdown 序列化约定使用标准扩展语法 **`==高亮文本==`**：
    - `appendInlineNodes` 解析 `==...==` 渲染为 `<mark class="memo-highlight">`；
    - DOM 转 Markdown 时将 `<mark>` 序列化为 `==...==`；
    - 实时输入支持在末尾敲完 `==文字==` 自动转换（或工具栏一键包裹/取消），源码模式下也支持选中文本点击高亮按钮包裹 `==...==`。
- **后端导出同步支持（`backend/session_service/memo_exporter.py`）**：
  - `Span` 增加 `highlight: bool = False`，解析行内 `==...==` 荧光高亮语法（注意不影响代码块 `` `...` `` 内的 `==`）。
  - **Word (`.docx`)**：对高亮片段设置 `run.font.highlight_color = WD_COLOR_INDEX.YELLOW`。
  - **PDF (`.pdf`)**：渲染为 `<mark class="hl">...</mark>`（柔和黄色背景 `#fef08a`，文字 `#1f2937`）。
  - **TXT (`.txt`)**：干净输出高亮内的纯文本（不带多余 `==` 符号）。

### 1.5 顺带修复气泡段间文本排版瑕疵
- 在真实截图中出现过 `Under CIF\n, we arrange...`（模型在 segment 中误带 `\n`）以及 `beingprovisionally`（相邻英文片段缺少空格）。
- 后端在 `backend/translation_agent/loop.py` / `schemas.py` 与系统提示词中明确禁止单句翻译在词间插入无意义换行、提醒严格保留英文词间空格（对非用户多段输入的意外段内孤立 `\n` 做合理校验或引导修复）；前端 `.bubble-content` 确保所有 `.seg-term` / `.seg-phrase` / `.seg-doc-ref` 均为纯 `display: inline` 且不产生额外换行。

---

## 二、后端核心翻译 Agent 深度升级（Anthropic Context Engineering 范式 + 外贸知识库 + 真实 API 实测）

用户实测反馈：用 `D:\Yipact\语料\连续对话.csv` 跑真实翻译时，关键词有识别，但 `insights`（潜台词、风险提示、推荐追问、不确定项提醒）缺失或质量不理想，且希望**引入系统整理的外贸领域专业术语与风险知识库，并参考 Anthropic 的 Context Engineering 理念精心设计上下文结构与占比，再用项目默认 API 实测调优**。

### 2.1 新建外贸领域知识库模块：`backend/translation_agent/trade_knowledge.py`
整理一份结构化、覆盖跨境外贸 6 大核心交易环节的轻量知识库（**60–80 条高频外贸术语 + 常见高风险商业话术模式**），每条包含 `id`、`category`、`terms`（中英文关键词/别名列表）、`definition`（简明专业释义）、`risk_signal`（常见业务风险/潜台词提示）。覆盖维度包括但不限于：
1. **询盘、订单与排产**：PO、PI（Proforma Invoice）、MOQ、Lead Time、Capacity Reservation（预留产能）、Forecast vs Firm Order（预测非正式承诺）、Trial Order（试单）、Sample / Golden Sample、Tooling / Mold Fee（模具费）、OEM / ODM。
2. **报价、付款与账期**：OA（Open Account 赊销）、T/T（电汇）、L/C（信用证 / Irrevocable L/C / At Sight / Usance）、D/P、D/A、Deposit（定金/预付款）、Balance Payment（尾款）、Credit Period / Payment Term 起算点（Invoice Date / B/L Date / Delivery Date）、Pay-when-paid（背靠背回款）、Bank Details Change / BEC（变更收款账户反欺诈）、Chargeback / Retention Money。
3. **国际贸易术语（Incoterms 2020）与保险**：EXW、FCA、FOB、CFR、CIF、CPT、CIP、DAP、DPU、DDP（含当地进口商 IOR 责任）、All Risks / ICC(A)(B)(C) 保险免赔额与除外责任、Risk Transfer（装运港装船转移 vs 目的港交付）。
4. **物流、清关与单证**：HS Code（海关商品归类）、B/L（Bill of Lading / Clean B/L 清洁提单 / Telex Release 电放）、AWB、Packing List、Commercial Invoice、CO / Form A / Form E（原产地证）、Discrepancy（单证不符点）、Undervaluation / Lower Value（低报货值合规风险）、Demurrage & Detention（滞港费/滞箱费）、ETA / ETD。
5. **质检、验收与售后**：AQL 抽样标准、Pre-shipment Inspection（装前验货）、Inspection upon Arrival（到货主观验收风险）、Warranty、RMA、Defect Rate、Rework / Credit Note。
6. **知识产权、渠道与合同条款**：Trademark Authorization（书面商标授权）、Exclusivity（独家代理权与最低采购量对等）、NDA / NNN、Non-Compete、Force Majeure、Liquidated Damages（违约金）、Governing Law & Arbitration。

### 2.2 基于 Anthropic Context Engineering 理念重构 `prompts.py` 与 `context_builder.py`
参考 Anthropic《Effective Context Engineering for AI Agents》与《Building Effective Agents》核心原则（高信噪比、静态前缀利于 Prompt Cache、结构化 XML 边界、Just-in-Time 动态检索、最小必要上下文占比）：

1. **清晰的静态系统前缀（`system` 消息，XML 结构化分区）**：
   - `<role>`：明确双语跨境商务口译与交易风险顾问双重职责（译文忠实克制；备注栏主动拆解潜台词、风险、追问与不确定项）。
   - `<annotation_rules>`：明确 `segments` 三类标注（`term` / `phrase` / `doc_ref`）的精准边界、禁止词间漏空格或误插换行、`doc_ref` 片段简短（4–20 字/词）。
   - `<insights_rubric>`：**彻底解决 insights 经常为空的问题！**
     - 明确规定：只要当前发言涉及**订单/产能、付款/账期、报价/起订量、Incoterms/责任划分、清关/HS编码/低报、单证/提单、商标授权/独家权、银行账户变更、模糊交期/验收标准、非承诺性大单画饼**等任意商业实质内容，**必须输出有针对性的 `insights`**（`subtext`、`risk`、`suggested_questions`、`uncertainty` 均使用 `target_language` 书写，具体、可操作、与译文不重复）；
     - 仅当当前发言属于纯礼貌寒暄或完全透明无风险的常规衔接句（例如 `"好的，收到"`、`"谢谢"`）时，才将 `insights` 留空（`null` / `[]`）。
     - 提醒模型：**即使说话者是中译英（如中国供应商说「账期从哪一天开始计算？」或「在收到书面授权前，我们不能使用该商标。」），只要该句涉及专业条款或交易边界，也同样为接收方生成对应目标语言的 `insights`！**
   - `<gold_few_shot_examples>`：**把精选的核心黄金示例转换为真实的 `submit_translation` 函数调用 JSON 示范**（4–5 条来自 `语料/连续对话.csv` 的跨场景精选：例如 `PO 预留产能`、`OA 60 days`、`HS code`、`CIF`、`账期中译英` + 1 条 `search_meeting_docs` -> `doc_ref` 示范），而不是把原始 CSV 的中文校对备注列原封不动塞进 user prompt！让模型一眼看懂完美的 `segments` + `insights` 工具调用输出格式。
2. **动态按需上下文检索（Just-in-Time Context Assembly，严格控制上下文占比）**：
   - 不要每次把全部 15 条 CSV 原始大对象 + 全部 70 条外贸词典硬塞给 LLM（那样会稀释注意力、挤占对话历史预算）。
   - 在 `context_builder.py` 中实现轻量的**双语相关性匹配与预算控制**：
     - 针对 `current.original` + 最近 4 条 `history`，从 `trade_knowledge.py` 动态检索 **Top-6 ~ Top-10** 最相关的外贸术语与风险模式；
     - 从 `语料/连续对话.csv` 动态检索 **Top-2 ~ Top-3** 最相近的对话参考条目（去重掉已在静态黄金示例中的条目）；
     - `history` 保留最近有效窗口（如最近 10–12 条），避免长对话无限膨胀；
     - 将动态数据以清晰的 XML 或精炼 JSON 结构组装到 `user` 消息末尾，保证上下文各部分比例均衡（静态规则+黄金示例简洁高密度，动态检索知识精准少量，当前对话与会前资料占据核心注意力）。

### 2.3 真实 API 端到端实测与自动化验收要求
1. **自动化单测全通过**：
   - 运行 `C:\Users\ASUS\AppData\Local\Python\pythoncore-3.14-64\python.exe -m unittest discover -s tests -v`，确保原有 31 项测试 + 本次新增测试（覆盖：外贸知识库动态检索与上下文预算控制、备忘录 `==荧光高亮==` 的 Word/PDF/TXT 导出校验、新提示词结构与 segment 空格/换行鲁棒性）**100% 全部通过**。
2. **真实 DeepSeek API 语料实测（务必执行，严禁打印或泄露 `api_key`）**：
   - 使用项目 `D:\Yipact\config.local.toml` 默认配置的真实 API，运行端到端翻译验证脚本，至少实测 `D:\Yipact\语料\连续对话.csv` 中的 **6 条核心语料句**（含英文→中文与中文→英文，例如：PO 预留产能、OA 60 days、HS code、CIF、pay once our customer pays us、银行信息变更，外加 1 条普通衔接句和 1 条带会前报价单 `doc_ref` 测试）：
     - 验证关键商务句的 `insights`（`subtext`、`risk`、`suggested_questions`、`uncertainty`）稳定非空、语言正确、内容贴合语料质量；
     - 验证 `segments` 拼接自然流畅，无词间漏空格、无异常 `\n` 断行，`term` / `phrase` / `doc_ref` 标注精准；
     - 验证普通衔接句克制不过度发散。
3. **前端静态自检**：
   - 对 `D:\Yipact\frontend\js\*.js` 全部执行 `node --check` 确认零语法错误，确认所有 CSS 大括号平衡、新增高亮图标在 `icons.js` 中已定义且尺寸受控。
4. 完成后汇报：修改与新建文件清单、单元测试结果、真实 API 语料实测摘要（展示每条实测句的 segments 与 insights 命中率/样本，绝不暴露 API 密钥）以及前端自检结果。
