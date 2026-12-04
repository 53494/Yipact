import MarkdownIt from "./vendor/markdown-it.min.js";
import { el } from "./icons.js";
import { appendCitedText, pointLength } from "./document_citation.js";

const markdown = new MarkdownIt({ html: false, typographer: false, linkify: false });
const tags = new Set("p h1 h2 h3 h4 h5 h6 ul ol li blockquote table thead tbody tr th td strong em s a".split(" "));

// Use MarkdownIt's block line maps. Within each block consume source text in
// order, so identical words in different table cells or list items stay distinct.
export function renderMarkdown(scroller, doc, anchor) {
  const root = el("article", "doc-paper doc-markdown");
  root.dir = "auto";
  const stack = [root];
  let source = "", cursor = 0, offset = 0;
  function setSource(map) {
    if (!map) return;
    source = doc.lines.slice(map[0], map[1]).map(line => line.text).join("\n");
    cursor = 0;
    offset = doc.lines[map[0]]?.start_offset ?? 0;
  }
  function textAt(parent, value) {
    const found = source.indexOf(value, cursor);
    if (found < 0) {
      parent.append(value);
      return;
    }
    offset += pointLength(source.slice(cursor, found));
    offset += appendCitedText(parent, value, offset, anchor);
    cursor = found + value.length;
  }
  function render(token) {
    const parent = stack.at(-1);
    if (token.nesting === -1) {
      if (token.tag === "a" && source.startsWith("](", cursor)) {
        const end = source.indexOf(")", cursor + 2);
        if (end !== -1) {
          offset += pointLength(source.slice(cursor, end + 1));
          cursor = end + 1;
        }
      }
      stack.pop();
      return;
    }
    // Inline maps restart for block paragraphs; table inlines share the row map.
    // Only start fresh for blocks that own text, avoiding repeated slices for a
    // multi-thousand-line list/table or deeply nested containers.
    if (token.type === "tr_open" || token.type === "inline" || token.type === "fence" || token.type === "code_block") setSource(token.map);
    if (token.nesting === 1) {
      const node = el(tags.has(token.tag) ? token.tag : "span");
      if (token.map) {
        node.dataset.lineNo = token.map[0] + 1;
        node.dataset.endLine = token.map[1];
      }
      if (token.tag === "ol" && token.attrGet("start")) node.start = Number(token.attrGet("start"));
      if (token.tag === "a") {
        const href = token.attrGet("href");
        if (/^(https?:\/\/|mailto:)/i.test(href || "")) {
          node.href = href;
          node.rel = "noreferrer noopener";
          node.target = "_blank";
        }
      }
      parent.append(node);
      stack.push(node);
    } else if (token.type === "inline") {
      for (const child of token.children || []) render(child);
    } else if (token.type === "fence" || token.type === "code_block") {
      const pre = el("pre"), code = el("code");
      if (token.type === "fence") {
        cursor = source.indexOf("\n") + 1;
        offset += pointLength(source.slice(0, cursor));
      }
      for (const [i, line] of token.content.replace(/\n$/, "").split("\n").entries()) {
        if (i) code.append("\n");
        textAt(code, line);
      }
      pre.dataset.lineNo = token.map[0] + 1;
      pre.dataset.endLine = token.map[1];
      pre.append(code);
      parent.append(pre);
    } else if (token.type === "code_inline") {
      const node = el("code");
      textAt(node, token.content);
      parent.append(node);
    } else if (token.type === "text" || token.type === "image") {
      // Remote image references in meeting materials are shown as alt text.
      textAt(parent, token.content);
    } else if (token.type === "softbreak" || token.type === "hardbreak") {
      const nextLine = source.indexOf("\n", cursor);
      if (nextLine >= 0) {
        offset += pointLength(source.slice(cursor, nextLine + 1));
        cursor = nextLine + 1;
      }
      parent.append(token.type === "hardbreak" ? el("br") : "\n");
    } else if (token.type === "hr") parent.append(el("hr"));
  }
  for (const token of markdown.parse(doc.full_text, {})) render(token);
  scroller.append(root);
}
