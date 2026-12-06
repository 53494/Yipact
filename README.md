# Yipact

**Read between the lines, clarify deal terms, and close cross-border business with confidence.**

**English** | [简体中文](./README.zh-CN.md)

Live Demo: [yipact.starseek.me](https://yipact.starseek.me) · Team: 平译近人 · Contact: [1650723167@qq.com](mailto:1650723167@qq.com)

---

## Why Yipact

In cross-border trade and international negotiations, misunderstandings rarely come from missing vocabulary. More often, the literal translation is completely fluent, while the commercial terms behind the sentence are misread.

Suppose a buyer writes: *"Our PO is still under approval. Could you reserve capacity for us in the meantime? We expect it to go through soon."* A standard translator renders this accurately word for word—yet if a junior sales rep immediately locks production capacity without a deposit or a cutoff date, any internal delay on the buyer's side leaves the factory bearing the idle-line loss. Or suppose a buyer asks to switch to *CIF Hamburg* and adds, *"So you're responsible until the goods arrive safely, right?"* A literal translation will not warn you that under CIF, while the seller pays freight and minimum insurance to the destination port, risk of loss or damage transfers as soon as the goods are loaded on board at the port of shipment.

**译拍即合 Yipact** is a real-time bilingual negotiation workspace built for cross-border business conversations, guided by three principles:

1. **Faithful primary translations**: Preserve the speaker's exact level of certainty, conditions, and caveats—never let AI commit on someone's behalf or inject unstated numbers into the translated message.
2. **Subtext and risks on the side**: Trade terminology definitions, relevant clauses from pre-meeting documents, risk alerts, and suggested follow-up questions appear privately in each participant's own language.
3. **Clear deal tracking as you talk**: Each participant has a private memo to record agreed items and open questions—or let AI organize them from the conversation—then export meeting minutes and resume the same meeting code in future rounds.

---

## How a Meeting Works

Below is a walkthrough of a first-order negotiation for solar energy-storage lamps (`SOL-800`), showing how both sides collaborate in the workspace.

> **Try it without configuring an API key:** After starting the app, open the workspace (`/app`) and click **Product walkthrough** to experience all five steps from both Chinese and English perspectives directly in your browser.

### 1. Create a Room, Attach Files, and Join by Code

The host selects their language, sets a meeting topic, and drops in relevant briefs, price sheets, or product specs (supports `.txt`, `.md`, `.csv`, `.json`, `.docx`, and `.pdf`). Yipact generates a 9-digit meeting code while indexing the files in the background. The partner enters the code, picks their preferred reading language, and joins immediately. Ten languages are supported out of the box: Simplified Chinese, Traditional Chinese, Cantonese, English, Japanese, Korean, Arabic, French, German, and Spanish.

| Host creates a room & attaches files | 9-digit meeting code & file indexing | Partner joins with code & language |
| :---: | :---: | :---: |
| ![Create meeting](frontend/js/assets/demo/step1/zh-create.png) | ![Waiting for partner](frontend/js/assets/demo/step1/zh-waiting.png) | ![Join meeting](frontend/js/assets/demo/step1/en-join.png) |

### 2. Speak Your Own Language in a Three-Pane Workspace

Once inside the room, each side types in their native language. Your own messages appear right away; incoming messages are translated into your chosen reading language along with private annotations (demo videos: [English view](frontend/js/assets/demo/step2/en-messages.mp4) · [Chinese view](frontend/js/assets/demo/step2/zh-messages.mp4)).

On desktop, the workspace defaults to a 60/40 split with draggable dividers:

- **Left — Bilingual conversation**: Annotations only appear on incoming translated messages, keeping your own outgoing messages clean and natural.
- **Top right — Notes & Meeting files tabs**: Keeps a pinned **Notes** tab alongside read-only tabs for every uploaded document. Hovering over a translated message or clicking **View notes** scrolls to its four-part breakdown: **Implied meaning**, **Risks**, **Suggested questions**, and **To clarify**. Routine small talk leaves unnecessary fields blank rather than forcing filler text.
- **Bottom right — Personal memo**: Private to you, with live Markdown formatting and `==highlight==` support.

**English buyer view**: All UI labels, file citations, and four-part notes are presented in English. When the supplier quotes `USD 28.50`, the right pane flags that this price is tied to `1,000 units of the standard configuration, FOB Shenzhen` and reminds the buyer to verify quote validity.

![English buyer workspace view](frontend/js/assets/demo/step3/en-annotations.png)

**Chinese supplier view**: When the buyer asks to switch to `CIF Hamburg` and `reserve capacity`, the right pane flags the responsibility mismatch around CIF risk transfer and surfaces three clickable follow-up questions in Chinese.

![Chinese supplier workspace view](frontend/js/assets/demo/step3/zh-annotations.png)

### 3. Three Inline Annotations & Source-Document Jump

Inline annotations use three distinct visual styles so you can tell at a glance what needs attention:

**Term definition (bold blue pill)**: Explains trade terms in context so both sides share the same definition. For example, clicking `CIF` clarifies that the seller arranges freight and minimum insurance to the destination port, while risk transfers on board at the port of shipment.

![Term definition card](frontend/js/assets/demo/step4/en-term.png)

**Cited files (yellow highlight)**: When a message touches pricing, MOQ, schedules, or payment clauses from uploaded files, only the relevant phrase is highlighted with its source reference. Clicking **Go to source** switches to the document tab and jumps straight to the exact passage—turning to and highlighting the exact PDF sentence, locating the original Word table cell, or preserving CSV columns and line breaks.

![Cited files and jump-to-source card](frontend/js/assets/demo/step4/en-source.png)

**Phrase explanation (blue dashed underline)**: Highlights commitment strength, vague timelines, or omitted conditions—for example, noting that `CIF Hamburg` has not yet been quoted.

![Phrase explanation card](frontend/js/assets/demo/step4/en-phrase.png)

Every annotation card and every **Suggested question** lets you launch a **Private follow-up (Ask AI)**. You can also highlight any text in an original or translated message to ask privately about wording or clause details using the live conversation and attached files—completely invisible to the other party.

### 4. AI Memo Summary, Export, and Multi-Round Continuity

Near the end of a negotiation, click **AI summary** in the memo pane to organize **agreed follow-ups** and **items still to confirm** without turning open points into settled commitments. You can refine or highlight entries manually and export the memo as `.txt`, `.docx`, or `.pdf` (demo videos: [English export](frontend/js/assets/demo/step5/en-memo.mp4) · [Chinese export](frontend/js/assets/demo/step5/zh-memo.mp4)).

When signed in with an account, ended meetings are automatically archived under **Recent meetings**, preserving your personal translation view, annotations, files, and memo for replay. When the next round starts, original participants can click **Continue meeting** or re-enter the same 9-digit meeting code to pick up right where they left off.

---

## Local Quick Start

### 1. Prerequisites & Dependencies

Requires Python 3.11 or later (Python 3.13 / 3.14 recommended):

```powershell
pip install "fastapi" "uvicorn[standard]" "httpx" "python-multipart" "python-docx" "pymupdf" "markdown-it-py"
```

### 2. Configure a Model Provider

Create `config.local.toml` in the repository root (ignored by `.gitignore`) with any OpenAI Chat Completions-compatible model that supports tool calling (for example, DeepSeek):

```toml
[provider]
base_url = "https://api.deepseek.com/v1"
api_key = "sk-your-api-key"
model = "deepseek-chat"
```

This file is optional—you can also start the app first and enter your API base URL, model name, and API key under **Settings → Translation model**. If you want to test email-code registration and password reset locally, you can also add an `[smtp]` section (`host`, `port`, `security`, `username`, `sender`, and `password` or `YIPACT_SMTP_PASSWORD`) to `config.local.toml`.

### 3. Start the Server

Pass `--local` to run the full local backend (running without `--local` redirects to the hosted demo):

```powershell
python run.py --local
```

Then open in your browser:

- Product showcase: `http://127.0.0.1:8765/`
- Meeting workspace: `http://127.0.0.1:8765/app` (open two browser windows or two profiles to simulate a two-party bilingual meeting)

---

## Project Structure

```text
Yipact/
├── backend/
│   ├── core/                # Configuration, unified errors, and Pydantic schemas
│   ├── account_service/     # Email verification, login sessions, and SMTP delivery
│   ├── control_service/     # 9-digit meeting codes, room lifecycle, and HTTP/WS routes
│   ├── session_service/     # Room state, per-recipient views, memo export, and SQLite archive
│   ├── document_rag/        # Multi-format document parsing, chunk retrieval, and citation anchors
│   ├── translation_agent/   # Trade knowledge base, corpus loader, translation loop, and summaries
│   └── feedback_service/    # User feedback persistence
├── frontend/
│   ├── showcase.html        # Product showcase page (/)
│   ├── index.html           # Bilingual meeting workspace (/app)
│   ├── styles/              # Themes, three-pane layout, document reader, and memo styles
│   └── js/                  # Native ES Modules, 10 UI locales, and interactive walkthrough assets
├── shared/                  # Shared reading-language instruction definitions
├── 语料/                    # Required bilingual negotiation few-shot corpus (连续对话.csv)
├── run.py                   # Local startup entry point (python run.py --local)
├── LICENSE                  # PolyForm Noncommercial License 1.0.0
├── README.md                # English README (default)
└── README.zh-CN.md          # Simplified Chinese README
```

---

## License & Contact

This project is licensed under the [PolyForm Noncommercial License 1.0.0](./LICENSE) (permitted for noncommercial use only).

For commercial licensing, collaboration, or inquiries, please contact: [1650723167@qq.com](mailto:1650723167@qq.com)
