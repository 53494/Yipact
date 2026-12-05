/**
 * 译拍即合 Yipact v2 — Zhihu-Inspired Real-Time Markdown Memo Editor
 *
 * Features:
 * - Compact Zhihu-style format toolbar (Undo, Redo, Heading, Bold, Italic,
 *   Bullet List, Numbered List, Quote, Divider, Code) and undoable clear.
 * - Live Markdown typing shortcuts (# , ## , ### , - , 1. , > , ---)
 * - XSS-safe bidirectional Markdown <-> DOM serialization
 * - 600ms debounced auto-save to PUT /api/sessions/{code}/memo
 * - AI 整理 (POST /api/sessions/{code}/memo/ai-assist)
 * - Export TXT / Word (.docx) / PDF (.pdf) via POST /api/sessions/{code}/memo/export
 */

import { createLocaleBindings, t } from "./i18n.js";
import { aiAssistMemo, exportMemo, updateMemo } from "./api.js";
import { el, icon } from "./icons.js";
import { sameMeetingRound, setMeetingMemo, store } from "./state.js";

/* ==========================================================================
   Safe Bidirectional Markdown <-> DOM Engine (Zero innerHTML of user input)
   ========================================================================== */

// Code spans own their delimiters. Keep offsets into the original line.
function inlineTokens(line) {
  const matches = [...line.matchAll(/\\[\\`=*]|`+|==|\*\*|\*/g)];
  const nextTick = new Map();
  const closingTick = new Map();
  for (let i = matches.length - 1; i >= 0; i--) {
    const delimiter = matches[i][0];
    if (delimiter[0] !== "`") continue;
    if (nextTick.has(delimiter)) closingTick.set(i, nextTick.get(delimiter));
    nextTick.set(delimiter, i);
  }
  const tokens = [];
  const pending = [];
  let pos = 0;
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    if (pos < match.index) tokens.push({start: pos, end: match.index});
    const delimiter = match[0];
    const token = {start: match.index, end: match.index + delimiter.length};
    if (closingTick.has(i)) {
      i = closingTick.get(i);
      token.code = line.slice(token.end, matches[i].index);
      token.end = matches[i].index + delimiter.length;
    } else if (delimiter[0] === "`") {
      token.unclosedTick = true;
    } else if (["==", "**", "*"].includes(delimiter)) {
      const index = pending.findIndex(item => item.delimiter === delimiter);
      if (index < 0) {
        pending.push({delimiter, token});
      } else {
        const open = pending[index].token;
        open.open = token.close = {"==": "mark", "**": "strong", "*": "em"}[delimiter];
        pending.length = index;
      }
    }
    tokens.push(token);
    pos = token.end;
  }
  if (pos < line.length) tokens.push({start: pos, end: line.length});
  return tokens;
}

function appendInlineNodes(parent, text) {
  const stack = [parent];
  for (const token of inlineTokens(text)) {
    const container = stack.at(-1);
    if (token.open) {
      const element = el(token.open, token.open === "mark" ? "memo-highlight" : "");
      container.append(element);
      stack.push(element);
    } else if (token.close) {
      stack.pop();
    } else if (token.code !== undefined) {
      container.append(el("code", "", token.code));
    } else {
      container.append(document.createTextNode(text.slice(token.start, token.end)));
    }
  }
}

const fencePattern = /^\s*(`{3,}|~{3,})(.*)$/;

function closesFence(match, fence) {
  return match && match[1].startsWith(fence) && !match[2].trim();
}

export function markdownToFragment(md) {
  const frag = document.createDocumentFragment();
  const normalized = String(md || "").replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return frag;

  const lines = normalized.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ```
    const fence = line.match(fencePattern);
    if (fence) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !closesFence(lines[i].match(fencePattern), fence[1])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = document.createElement("pre");
      pre.dataset.fence = fence[1];
      pre.dataset.info = fence[2];
      pre.append(el("code", "", codeLines.join("\n")));
      frag.append(pre);
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      frag.append(document.createElement("hr"));
      i += 1;
      continue;
    }

    // Heading H1-H3
    const hMatch = line.match(/^\s*(#{1,3})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const h = document.createElement(`h${level}`);
      appendInlineNodes(h, hMatch[2].trim());
      frag.append(h);
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      const bq = document.createElement("blockquote");
      quoteLines.forEach((ql, idx) => {
        if (idx > 0) bq.append(document.createElement("br"));
        appendInlineNodes(bq, ql);
      });
      frag.append(bq);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = document.createElement("ul");
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const li = document.createElement("li");
        appendInlineNodes(li, lines[i].replace(/^\s*[-*+]\s+/, ""));
        ul.append(li);
        i += 1;
      }
      frag.append(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = document.createElement("ol");
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement("li");
        appendInlineNodes(li, lines[i].replace(/^\s*\d+\.\s+/, ""));
        ol.append(li);
        i += 1;
      }
      frag.append(ol);
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|~~~|#{1,3}\s+|>\s?|[-*+]\s+|\d+\.\s+|([-*_])\2{2,}\s*$)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const p = document.createElement("p");
    paraLines.forEach((pl, idx) => {
      if (idx > 0) p.append(document.createElement("br"));
      appendInlineNodes(p, pl);
    });
    frag.append(p);
  }

  return frag;
}

function serializeInline(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue || "";
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const tag = node.tagName.toLowerCase();
  if (tag === "br") return "\n";

  let inner = "";
  for (const child of node.childNodes) {
    inner += serializeInline(child);
  }
  if (tag === "mark") return inner ? "==" + inner + "==" : "";
  if (tag === "strong" || tag === "b") {
    return inner.trim() ? `**${inner}**` : inner;
  }
  if (tag === "em" || tag === "i") {
    return inner.trim() ? `*${inner}*` : inner;
  }
  if (tag === "code") {
    const code = node.textContent || "";
    const width = (code.match(/`+/g) || []).reduce((max, run) => Math.max(max, run.length), 0) + 1;
    const fence = "`".repeat(width);
    return code ? fence + code + fence : "";
  }
  return inner;
}

export function domToMarkdown(root) {
  const blocks = [];

  function pushInlineBuffer(buf) {
    const clean = buf.replace(/\u00a0/g, " ").trimEnd();
    if (clean.trim()) blocks.push(clean);
  }

  let looseInline = "";
  const flushLoose = () => {
    if (looseInline) {
      pushInlineBuffer(looseInline);
      looseInline = "";
    }
  };

  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      looseInline += node.nodeValue || "";
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;

    const tag = node.tagName.toLowerCase();

    if (["strong", "b", "em", "i", "code", "span", "a", "mark"].includes(tag)) {
      looseInline += serializeInline(node);
      continue;
    }

    flushLoose();

    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
      const level = Math.min(3, Number(tag.slice(1)) || 2);
      const txt = serializeInline(node).replace(/\u00a0/g, " ").trim();
      if (txt) blocks.push(`${"#".repeat(level)} ${txt}`);
    } else if (tag === "hr") {
      blocks.push("---");
    } else if (tag === "pre") {
      const code = node.textContent || "";
      let fence = node.dataset.fence || "```";
      for (const line of code.split("\n")) {
        const match = line.match(fencePattern);
        if (closesFence(match, fence)) fence = match[1] + fence[0];
      }
      blocks.push(fence + (node.dataset.info || "") + "\n" + code + "\n" + fence);
    } else if (tag === "blockquote") {
      const txt = serializeInline(node).replace(/\u00a0/g, " ").trim();
      if (txt) {
        const quoted = txt
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n");
        blocks.push(quoted);
      }
    } else if (tag === "ul") {
      const items = [];
      for (const li of node.querySelectorAll(":scope > li")) {
        const txt = serializeInline(li).replace(/\u00a0/g, " ").trim();
        if (txt) items.push(`- ${txt}`);
      }
      if (items.length) blocks.push(items.join("\n"));
    } else if (tag === "ol") {
      const items = [];
      let idx = 1;
      for (const li of node.querySelectorAll(":scope > li")) {
        const txt = serializeInline(li).replace(/\u00a0/g, " ").trim();
        if (txt) {
          items.push(`${idx}. ${txt}`);
          idx += 1;
        }
      }
      if (items.length) blocks.push(items.join("\n"));
    } else if (tag === "p" || tag === "div") {
      // Handle nested block elements inside Chrome-created <div> wrappers
      const hasNestedBlock = Array.from(node.children).some((c) =>
        ["p", "div", "ul", "ol", "blockquote", "pre", "h1", "h2", "h3", "hr"].includes(
          c.tagName.toLowerCase(),
        ),
      );
      if (hasNestedBlock) {
        const sub = domToMarkdown(node);
        if (sub) blocks.push(sub);
      } else {
        const txt = serializeInline(node).replace(/\u00a0/g, " ").trim();
        if (txt) blocks.push(txt);
      }
    } else {
      const txt = serializeInline(node).replace(/\u00a0/g, " ").trim();
      if (txt) blocks.push(txt);
    }
  }

  flushLoose();
  return blocks.join("\n\n").trim();
}

/* ==========================================================================
   Memo Editor Controller
   ========================================================================== */

function selectedTextRuns(editor, range) {
  if (range.collapsed || !editor.contains(range.commonAncestorContainer)) return [];
  const ancestor = range.commonAncestorContainer;
  const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
  const runs = [];
  let node = ancestor.nodeType === Node.TEXT_NODE ? ancestor : walker.nextNode();
  while (node) {
    if (range.intersectsNode(node) && !node.parentElement.closest("code, pre")) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      if (start < end) runs.push({node, start, end, mark: node.parentElement.closest("mark")});
    }
    node = walker.nextNode();
  }
  return runs;
}

function wrapHighlight(node) {
  const mark = el("mark", "memo-highlight");
  node.replaceWith(mark);
  mark.append(node);
}

function toggleSelectedRuns(runs, selection) {
  if (!runs.length) return false;
  const remove = runs.every(run => run.mark);
  // Split existing marks at text boundaries, preserving nested bold / italic.
  // Keep the text nodes themselves so selection offsets remain valid.
  for (const mark of new Set(runs.map(run => run.mark).filter(Boolean))) {
    if (mark.childNodes.length === 1 && mark.firstChild.nodeType === Node.TEXT_NODE) continue;
    const walker = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT);
    const leaves = [];
    while (walker.nextNode()) leaves.push(walker.currentNode);
    mark.replaceWith(...mark.childNodes);
    leaves.forEach(wrapHighlight);
  }
  const selected = [];
  const parents = new Set();
  for (const {node, start, end} of runs) {
    const mark = node.parentElement.closest("mark");
    const parent = (mark || node).parentNode;
    parents.add(parent);
    const fragments = document.createDocumentFragment();
    for (const [text, highlight, inRange] of [
      [node.data.slice(0, start), Boolean(mark), false],
      [node.data.slice(start, end), !remove, true],
      [node.data.slice(end), Boolean(mark), false],
    ]) {
      if (!text) continue;
      const leaf = document.createTextNode(text);
      fragments.append(leaf);
      if (highlight) wrapHighlight(leaf);
      if (inRange) selected.push(leaf);
    }
    (mark || node).replaceWith(fragments);
  }
  for (const parent of parents) {
    for (const mark of parent.querySelectorAll(":scope > mark")) {
      while (mark.nextSibling?.nodeName === "MARK") {
        const adjacent = mark.nextSibling;
        mark.append(...adjacent.childNodes);
        adjacent.remove();
      }
    }
  }
  const range = document.createRange();
  range.setStart(selected[0], 0);
  range.setEnd(selected.at(-1), selected.at(-1).length);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

export function createMemoController({ container, showToast }) {
  const labels = createLocaleBindings();
  const menuLabels = createLocaleBindings();
  let saveStatusKey = "chat.private";
  let writeQueue = Promise.resolve();
  let generation = 0;
  let currentMarkdown = "";
  let lastSavedMarkdown = "";
  let hydratedMeetingCode = null;
  let dirty = false;
  let saveTimer = null;
  let activeMenu = null;
  let menuCleanup = null;

  /* ---------- Build Static DOM ---------- */
  container.classList.add("memo-pane");

  // 1. Topbar
  const topbar = el("div", "memo-topbar");
  const topLeft = el("div", "memo-topbar-left");
  const titleEl = el("h3", "memo-pane-title");
  titleEl.append(icon("notebook"), labels.node("span", "", "memo.title"));
  const saveStatusEl = labels.node("span", "memo-save-status", () => t(saveStatusKey));
  saveStatusEl.setAttribute("role", "status");
  topLeft.append(titleEl, saveStatusEl);

  const topActions = el("div", "memo-topbar-actions");

  const aiBtn = el("button", "memo-ai-btn");
  aiBtn.type = "button";
  labels.attrs(aiBtn, "memo.aiTitle", "title");
  const aiLabel = labels.node("span", "", () => t(aiBtn.disabled ? "memo.organizing" : "memo.ai"));
  aiBtn.append(icon("wand"), aiLabel);

  const exportBtn = el("button", "memo-export-btn");
  exportBtn.type = "button";
  labels.attrs(exportBtn, "memo.exportTitle", "title");
  exportBtn.append(
    icon("download"),
    labels.node("span", "", "memo.export"),
    icon("chevronDown"),
  );

  topActions.append(aiBtn, exportBtn);
  topbar.append(topLeft, topActions);

  // 2. Zhihu-Inspired Compact Format Toolbar
  const toolbar = el("div", "memo-toolbar");
  const toolsGroup = el("div", "memo-tools-group");

  const toolButtons = {};
  function makeTool(key, iconName, onClick) {
    const btn = el("button", "memo-tool-btn");
    btn.type = "button";
    labels.attrs(btn, `memo.${key}`, "title", "aria-label");
    btn.append(icon(iconName));
    // Prevent losing selection in contenteditable when clicking toolbar
    btn.onmousedown = (e) => e.preventDefault();
    btn.onclick = (e) => {
      e.preventDefault();
      onClick(btn);
    };
    toolButtons[key] = btn;
    toolsGroup.append(btn);
    return btn;
  }

  function execCmd(cmd, value = null) {
    wysiwyg.focus();
    try {
      document.execCommand(cmd, false, value);
    } catch {
      // ignore unsupported browser command
    }
    onWysiwygChanged();
    refreshActiveToolStates();
  }

  makeTool("undo", "undo", () => execCmd("undo"));
  makeTool("redo", "redo", () => execCmd("redo"));
  toolsGroup.append(el("span", "memo-tool-sep"));

  makeTool("heading", "heading", (btn) => {
    openHeadingMenu(btn);
  });
  makeTool("bold", "bold", () => execCmd("bold"));
  makeTool("italic", "italic", () => execCmd("italic"));
  const highlightBtn = makeTool("highlight", "highlighter", () => {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const runs = selectedTextRuns(wysiwyg, selection.getRangeAt(0));
    if (toggleSelectedRuns(runs, selection)) onWysiwygChanged();
    refreshActiveToolStates();
  });
  highlightBtn.setAttribute("aria-pressed", "false");
  toolsGroup.append(el("span", "memo-tool-sep"));

  makeTool("ul", "listUl", () => execCmd("insertUnorderedList"));
  makeTool("ol", "listOl", () => execCmd("insertOrderedList"));
  makeTool("quote", "quote", () => toggleBlockquote());
  makeTool("hr", "minus", () => execCmd("insertHorizontalRule"));
  makeTool("code", "code", () => toggleInlineOrBlockCode());

  const clearBtn = el("button", "memo-tool-btn memo-clear");
  clearBtn.type = "button";
  labels.attrs(clearBtn, "memo.clear", "title", "aria-label");
  clearBtn.append(icon("trash"));
  clearBtn.onmousedown = event => event.preventDefault();
  clearBtn.onclick = () => {
    if (clearBtn.disabled) return;
    wysiwyg.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(wysiwyg);
    selection.removeAllRanges();
    selection.addRange(range);
    // A native delete is one undo transaction and preserves rich formatting.
    execCmd("delete");
    void saveNow();
  };
  toolbar.append(toolsGroup, clearBtn);

  // 3. Editor Area
  const editorWrap = el("div", "memo-editor-wrap");

  const wysiwyg = el("div", "memo-wysiwyg is-empty");
  wysiwyg.contentEditable = "true";
  wysiwyg.spellcheck = false;
  wysiwyg.setAttribute("role", "textbox");
  wysiwyg.setAttribute("aria-multiline", "true");
  labels.attrs(wysiwyg, "memo.personal", "aria-label");
  labels.attrs(wysiwyg, "memo.placeholder", "data-placeholder");
  wysiwyg.dir = "auto";
  clearBtn.disabled = true;
  editorWrap.append(wysiwyg);
  container.replaceChildren(topbar, toolbar, editorWrap);

  /* ---------- Popover Menu Utilities ---------- */
  function closeMenus() {
    menuLabels.clear();
    if (menuCleanup) {
      menuCleanup();
      menuCleanup = null;
    }
    if (activeMenu) {
      activeMenu.remove();
      activeMenu = null;
    }
  }

  function showMenuPopover(anchorBtn, items) {
    closeMenus();
    const menu = el("div", "memo-menu-popover");
    for (const item of items) {
      const btn = el("button", "memo-menu-item");
      btn.type = "button";
      const left = el("span", "memo-menu-item-left");
      if (item.iconName) left.append(icon(item.iconName));
      left.append(menuLabels.node("span", "", item.label));
      btn.append(left);
      if (item.meta) btn.append(el("span", "memo-menu-ext", item.meta));
      btn.onmousedown = (e) => e.preventDefault();
      btn.onclick = () => {
        closeMenus();
        item.onSelect();
      };
      menu.append(btn);
    }
    document.body.append(menu);
    activeMenu = menu;

    const r = anchorBtn.getBoundingClientRect();
    const mw = menu.offsetWidth || 168;
    const mh = menu.offsetHeight || 150;
    let left = Math.min(window.innerWidth - mw - 10, Math.max(10, r.right - mw));
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 10 && r.top - mh - 6 > 10) {
      top = r.top - mh - 6;
    }
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    const onOutside = (e) => {
      if (!menu.contains(e.target) && !anchorBtn.contains(e.target)) {
        closeMenus();
      }
    };
    const onEsc = (e) => {
      if (e.key === "Escape") closeMenus();
    };
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onEsc);
    menuCleanup = () => {
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onEsc);
    };
  }

  function openHeadingMenu(anchorBtn) {
    showMenuPopover(anchorBtn, [
      { label: "memo.paragraph", meta: "P", onSelect: () => execCmd("formatBlock", "p") },
      { label: () => t("memo.level", { level: 1 }), meta: "H1", onSelect: () => execCmd("formatBlock", "h1") },
      { label: () => t("memo.level", { level: 2 }), meta: "H2", onSelect: () => execCmd("formatBlock", "h2") },
      { label: () => t("memo.level", { level: 3 }), meta: "H3", onSelect: () => execCmd("formatBlock", "h3") },
    ]);
  }

  function toggleBlockquote() {
    wysiwyg.focus();
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    const bq = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(
      "blockquote",
    );
    if (bq && wysiwyg.contains(bq)) {
      execCmd("formatBlock", "p");
    } else {
      execCmd("formatBlock", "blockquote");
    }
  }

  function toggleInlineOrBlockCode() {
    wysiwyg.focus();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const text = range.toString();
    if (!text) {
      // Insert an empty code block
      const pre = document.createElement("pre");
      const code = el("code", "", " ");
      pre.append(code);
      range.insertNode(pre);
      const nextRange = document.createRange();
      nextRange.selectNodeContents(code);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      onWysiwygChanged();
      return;
    }
    if (text.includes("\n")) {
      const pre = document.createElement("pre");
      pre.append(el("code", "", text));
      range.deleteContents();
      range.insertNode(pre);
    } else {
      const code = el("code", "", text);
      range.deleteContents();
      range.insertNode(code);
      const after = document.createTextNode(" ");
      code.after(after);
      const nextRange = document.createRange();
      nextRange.setStartAfter(after);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
    onWysiwygChanged();
  }

  function renderWysiwygContent(md) {
    wysiwyg.replaceChildren(markdownToFragment(md));
    syncEmptyClass();
  }

  function syncEmptyClass() {
    const hasContent =
      (wysiwyg.textContent || "").trim().length > 0 ||
      wysiwyg.querySelector("hr, pre") !== null;
    wysiwyg.classList.toggle("is-empty", !hasContent);
    clearBtn.disabled = !hasContent;
  }

  /* ---------- Live Markdown Shortcut Triggers inside WYSIWYG ---------- */
  function tryLiveMarkdownTrigger() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return false;

    const textBefore = (node.nodeValue || "").slice(0, range.startOffset);
    if (textBefore.endsWith("==") && !node.parentElement.closest("mark, code, pre")) {
      const tokens = inlineTokens(textBefore);
      if (tokens.at(-1)?.close === "mark" && !tokens.some(t => t.unclosedTick)) {
        const open = tokens.findLast(t => t.open === "mark");
        const mark = el("mark", "memo-highlight");
        appendInlineNodes(mark, textBefore.slice(open.end, -2));
        const tail = node.splitText(range.startOffset);
        node.deleteData(open.start, node.length - open.start);
        tail.before(mark);
        range.setStart(tail, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
    }
    // Only trigger when at start of block
    const block = node.parentElement?.closest("p, div, li, h1, h2, h3, blockquote");
    if (block && block.textContent?.trimStart().indexOf(textBefore.trimStart()) !== 0) {
      return false;
    }

    const rules = [
      { re: /^#\s$/, cmd: "formatBlock", arg: "h1" },
      { re: /^##\s$/, cmd: "formatBlock", arg: "h2" },
      { re: /^###\s$/, cmd: "formatBlock", arg: "h3" },
      { re: /^[-*]\s$/, cmd: "insertUnorderedList", arg: null },
      { re: /^1\.\s$/, cmd: "insertOrderedList", arg: null },
      { re: /^>\s$/, cmd: "formatBlock", arg: "blockquote" },
    ];

    for (const rule of rules) {
      if (rule.re.test(textBefore)) {
        const delRange = document.createRange();
        delRange.setStart(node, 0);
        delRange.setEnd(node, range.startOffset);
        sel.removeAllRanges();
        sel.addRange(delRange);
        document.execCommand("delete");
        document.execCommand(rule.cmd, false, rule.arg);
        return true;
      }
    }
    return false;
  }

  /* ---------- Active Toolbar Highlighting (Zhihu Blue State) ---------- */
  function refreshActiveToolStates() {
    const sel = window.getSelection();
    let highlighted = false;
    if (sel?.rangeCount && wysiwyg.contains(sel.anchorNode)) {
      const runs = selectedTextRuns(wysiwyg, sel.getRangeAt(0));
      highlighted = sel.isCollapsed
        ? Boolean(sel.anchorNode.parentElement?.closest("mark"))
        : runs.length > 0 && runs.every(run => run.mark);
    }
    highlightBtn.classList.toggle("is-active", highlighted);
    highlightBtn.setAttribute("aria-pressed", String(highlighted));
    if (!sel || !sel.rangeCount || !wysiwyg.contains(sel.anchorNode)) return;
    try {
      toolButtons.bold.classList.toggle("is-active", document.queryCommandState("bold"));
      toolButtons.italic.classList.toggle("is-active", document.queryCommandState("italic"));
      toolButtons.ul.classList.toggle("is-active", document.queryCommandState("insertUnorderedList"));
      toolButtons.ol.classList.toggle("is-active", document.queryCommandState("insertOrderedList"));
    } catch {
      // ignore
    }
    const anchorEl =
      sel.anchorNode.nodeType === 1
        ? sel.anchorNode
        : sel.anchorNode.parentElement;
    toolButtons.heading.classList.toggle(
      "is-active",
      Boolean(anchorEl?.closest("h1, h2, h3")),
    );
    toolButtons.quote.classList.toggle(
      "is-active",
      Boolean(anchorEl?.closest("blockquote")),
    );
    toolButtons.code.classList.toggle(
      "is-active",
      Boolean(anchorEl?.closest("code, pre")),
    );
  }

  document.addEventListener("selectionchange", refreshActiveToolStates);

  /* ---------- Save Status & Debounced Auto-Save ---------- */
  function setSaveStatus(state, key) {
    saveStatusKey = key;
    saveStatusEl.className = `memo-save-status${state ? ` is-${state}` : ""}`;
    saveStatusEl.textContent = t(key);
  }

  // Saving, AI assistance and exporting all write the server's memo. Serialize
  // them and apply acknowledgements only to the meeting that initiated them.
  function queueWrite(action) {
    const meeting = store.meeting;
    const session = generation;
    const isCurrent = () => meeting && session === generation && sameMeetingRound(store.meeting, meeting);
    const task = writeQueue.then(() => isCurrent() && action(meeting, isCurrent));
    writeQueue = task.catch(() => {});
    return task;
  }

  function acknowledge(content, memo) {
    lastSavedMarkdown = content;
    dirty = currentMarkdown !== content;
    setMeetingMemo(memo || { content });
    if (!dirty) setSaveStatus("saved", "memo.saved");
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    return queueWrite(async (meeting, isCurrent) => {
      if (!dirty) return;
      const latest = currentMarkdown;
      setSaveStatus("saving", "memo.saving");
      try {
        const saved = await updateMemo(meeting, latest);
        if (isCurrent()) acknowledge(saved?.content ?? latest, saved);
      } catch (err) {
        if (isCurrent()) {
          setSaveStatus("error", "memo.saveFailed");
          showToast?.(err.message || t("memo.saveFailed"), "error");
        }
      }
    });
  }

  function scheduleSave() {
    dirty = true;
    setSaveStatus("", "memo.editing");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 600);
  }

  function onWysiwygChanged() {
    syncEmptyClass();
    currentMarkdown = domToMarkdown(wysiwyg);
    scheduleSave();
  }

  wysiwyg.addEventListener("input", (e) => {
    if (!e.isComposing) {
      tryLiveMarkdownTrigger();
    }
    onWysiwygChanged();
  });

  wysiwyg.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    // Typing --- + Enter inserts horizontal divider
    if (e.key === "Enter" && !e.shiftKey) {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      if (node?.nodeType === Node.TEXT_NODE && /^\s*---\s*$/.test(node.nodeValue || "")) {
        e.preventDefault();
        const block = node.parentElement?.closest("p, div");
        if (block && wysiwyg.contains(block)) {
          const hr = document.createElement("hr");
          const p = document.createElement("p");
          p.append(document.createElement("br"));
          if (block === wysiwyg) block.replaceChildren(hr, p);
          else block.replaceWith(hr, p);
          const next = document.createRange();
          next.setStart(p, 0);
          next.collapse(true);
          sel.removeAllRanges();
          sel.addRange(next);
          onWysiwygChanged();
          return;
        }
      }
    }
  });

  wysiwyg.addEventListener("paste", (e) => {
    e.preventDefault();
    const plain = (e.clipboardData || window.clipboardData).getData("text/plain");
    if (!plain) return;
    // If multi-line markdown pasted into empty editor, render cleanly!
    if (
      (wysiwyg.textContent || "").trim() === "" &&
      /(^|\n)(#{1,3}\s|[-*]\s|\d+\.\s|>\s|\*\*)|==[^\n]+?==/.test(plain)
    ) {
      renderWysiwygContent(plain);
      onWysiwygChanged();
    } else {
      document.execCommand("insertText", false, plain);
      onWysiwygChanged();
    }
  });

  wysiwyg.addEventListener("blur", () => {
    if (dirty) saveNow();
  });

  aiBtn.onclick = async () => {
    if (!store.meeting || aiBtn.disabled) return;
    clearTimeout(saveTimer);
    aiBtn.disabled = true;
    aiLabel.textContent = t("memo.organizing");
    aiBtn.replaceChildren(el("span", "spinner"), aiLabel);
    setSaveStatus("saving", "memo.organizing");
    await queueWrite(async (meeting, isCurrent) => {
      const draft = currentMarkdown;
      try {
        const updated = await aiAssistMemo(meeting, { current_content: draft });
        if (!isCurrent()) return;
        const next = String(updated?.content ?? "");
        if (currentMarkdown !== draft) {
          // A keystroke or clear during generation takes precedence.
          acknowledge(next, updated);
          scheduleSave();
          return;
        }
        currentMarkdown = next;
        renderWysiwygContent(next);
        acknowledge(next, updated);
        setSaveStatus("saved", "memo.organized");
        showToast?.(t("memo.organized"), "success");
      } catch (err) {
        if (!isCurrent()) return;
        if (dirty) scheduleSave();
        setSaveStatus("error", "memo.aiFailed");
        showToast?.(err.message || t("memo.aiFailed"), "error");
      } finally {
        if (isCurrent()) {
          aiBtn.disabled = false;
          aiLabel.textContent = t("memo.ai");
          aiBtn.replaceChildren(icon("wand"), aiLabel);
        }
      }
    });
  };

  /* ---------- Export Dropdown (TXT / Word .docx / PDF .pdf) ---------- */
  async function runExport(format) {
    if (!store.meeting || exportBtn.disabled) return;
    const latest = currentMarkdown;
    const code = store.meeting.code;

    const baseTitle =
      (store.meeting?.title || "").trim() ||
      t("memo.filename", { code: store.meeting?.formatted_code || code });

    exportBtn.disabled = true;
    await queueWrite(async (meeting, isCurrent) => {
      try {
        const { blob, filename } = await exportMemo(meeting, {
          format,
          content: latest,
          filename: baseTitle,
        });
        if (!isCurrent()) return;
        acknowledge(latest);
        if (dirty) scheduleSave();

        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);

        showToast?.(t("memo.exported", { name: filename }), "success");
      } catch (err) {
        if (isCurrent()) showToast?.(err.message || t("memo.exportFailed"), "error");
      } finally {
        if (isCurrent()) exportBtn.disabled = false;
      }
    });
  }

  exportBtn.onclick = (e) => {
    e.stopPropagation();
    showMenuPopover(exportBtn, [
      {
        iconName: "fileText",
        label: "memo.txt",
        meta: ".txt",
        onSelect: () => runExport("txt"),
      },
      {
        iconName: "fileText",
        label: "memo.word",
        meta: ".docx",
        onSelect: () => runExport("docx"),
      },
      {
        iconName: "fileText",
        label: "memo.pdf",
        meta: ".pdf",
        onSelect: () => runExport("pdf"),
      },
    ]);
  };

  /* ---------- Hydration & Reset ---------- */
  function hydrateFromMeeting() {
    const meeting = store.meeting;
    if (!meeting) return;
    const serverMd = String(meeting.memo?.content ?? "");

    // Hydrate whenever entering a new meeting, or when not actively dirty
    if (hydratedMeetingCode !== meeting.code) {
      hydratedMeetingCode = meeting.code;
      currentMarkdown = serverMd;
      lastSavedMarkdown = serverMd;
      dirty = false;
      renderWysiwygContent(serverMd);
      setSaveStatus(serverMd ? "saved" : "", serverMd ? "memo.synced" : "chat.private");
    } else if (!dirty && serverMd !== lastSavedMarkdown) {
      currentMarkdown = serverMd;
      lastSavedMarkdown = serverMd;
      renderWysiwygContent(serverMd);
      setSaveStatus("saved", "memo.synced");
    }
  }

  function reset() {
    generation++;
    writeQueue = Promise.resolve();
    aiBtn.disabled = false;
    aiLabel.textContent = t("memo.ai");
    aiBtn.replaceChildren(icon("wand"), aiLabel);
    exportBtn.disabled = false;
    clearTimeout(saveTimer);
    saveTimer = null;
    closeMenus();
    hydratedMeetingCode = null;
    currentMarkdown = "";
    lastSavedMarkdown = "";
    dirty = false;
    wysiwyg.replaceChildren();
    syncEmptyClass();
    setSaveStatus("", "chat.private");
  }

  return {
    hydrateFromMeeting,
    refreshLocale() {
      labels.refresh();
      menuLabels.refresh();
    },
    reset,
    flushSave: saveNow,
    closeMenus,
  };
}
