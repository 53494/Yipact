import { el } from "./icons.js";
import { appendCitedText, pointLength } from "./document_citation.js";
import { t } from "./i18n.js";

// Keep distant citations addressable without creating thousands of offscreen rows.
function batches(root, count, anchorIndex, appendGroup, fill) {
  const size = 80;
  const observer = count > 800 && typeof IntersectionObserver === "function"
    ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) {
          observer.unobserve(target);
          fill(target, +target.dataset.start, Math.min(count, +target.dataset.start + size));
        }
      }
    }, { root, rootMargin: "300px" }) : null;
  for (let start = 0; start < count; start += size) {
    const end = Math.min(count, start + size);
    const group = appendGroup(end - start);
    if (!observer || !start || (anchorIndex >= start && anchorIndex < end)) fill(group, start, end);
    else {
      group.dataset.start = start;
      observer.observe(group);
    }
  }
  return () => observer?.disconnect();
}

export function renderSheet(scroller, doc, anchor) {
  const rows = doc.csv_rows ?? doc.lines.map(line => line.text.split(" | "));
  const display = doc.csv_display_rows ?? rows;
  const wrapper = el("div", "doc-sheet");
  const table = el("table");
  table.setAttribute("aria-label", doc.filename);
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 1);
  function rowAt(index) {
    const header = index === 0;
    const row = el("tr");
    row.dataset.lineNo = index + 1;
    const number = el("th", "sheet-number", index + 1);
    number.scope = "row";
    row.append(number);
    let offset = doc.lines[index]?.start_offset ?? 0;
    for (const [column, text] of rows[index].entries()) {
      const cell = el(header ? "th" : "td");
      if (header) cell.scope = "col";
      cell.dir = "auto";
      const visible = display[index]?.[column] ?? text;
      appendCitedText(cell, visible, offset, anchor);
      if (cell.querySelector("mark")) cell.classList.add("cited-cell");
      row.append(cell);
      offset += pointLength(text) + 3; // The retrieval text joins cells with " | ".
    }
    return row;
  }
  if (rows.length) table.createTHead().append(rowAt(0));
  wrapper.append(table);
  scroller.append(wrapper);
  return batches(scroller, Math.max(0, rows.length - 1), (anchor?.first ?? 0) - 2, count => {
    const body = table.createTBody();
    const spacer = body.insertRow().insertCell();
    spacer.colSpan = columns + 1;
    spacer.style.height = `${count * 34}px`;
    return body;
  }, (body, start, end) => {
    const rowsToShow = document.createDocumentFragment();
    for (let index = start + 1; index <= end; index++) rowsToShow.append(rowAt(index));
    body.replaceChildren(rowsToShow);
  });
}

function jsonLine(target, line, anchor) {
  let cursor = 0, offset = line.start_offset;
  const tokens = /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  for (const match of line.text.matchAll(tokens)) {
    offset += appendCitedText(target, line.text.slice(cursor, match.index), offset, anchor);
    const content = match[0];
    cursor = match.index + content.length;
    const type = content.startsWith('"') ? (/^\s*:/.test(line.text.slice(cursor)) ? "key" : "string") : "literal";
    const token = el("span", `json-${type}`);
    offset += appendCitedText(token, content, offset, anchor);
    target.append(token);
  }
  appendCitedText(target, line.text.slice(cursor), offset, anchor);
}

export function renderText(scroller, doc, anchor) {
  const json = doc.file_type === "json";
  const paper = el("article", json ? "doc-json" : "doc-paper doc-plain");
  paper.dir = json ? "ltr" : "auto";
  scroller.append(paper);
  return batches(scroller, doc.lines.length, (anchor?.first ?? 0) - 1, count => {
    const part = el("div");
    part.style.minHeight = `${count * 22}px`;
    paper.append(part);
    return part;
  }, (part, start, end) => {
    part.style.minHeight = "";
    const group = document.createDocumentFragment();
    for (const line of doc.lines.slice(start, end)) {
      const paragraph = el(json ? "div" : "p");
      paragraph.dataset.lineNo = line.line_no;
      if (!json) paragraph.dir = "auto";
      if (json) jsonLine(paragraph, line, anchor);
      else appendCitedText(paragraph, line.text, line.start_offset, anchor);
      group.append(paragraph);
    }
    part.append(group);
  });
}

export function renderWord(scroller, doc, anchor, signal) {
  const paper = el("article", "doc-paper doc-word");
  paper.dir = "auto";
  let media, observer;
  const color = value => /^#[0-9a-f]{6}$/i.test(value || "");

  async function loadImage(holder) {
    const img = holder.firstChild;
    function unavailable() {
      if (signal.aborted) return;
      const label = el("span", "word-image-alt", img.alt || t("viewer.missingImage"));
      if (!img.alt) label.dataset.viewerText = "missingImage";
      holder.replaceChildren(label);
    }
    try {
      media ??= import("./document_word_media.js").then(({ wordImages }) => wordImages(doc, signal));
      const lookup = await media;
      if (signal.aborted) return;
      const url = lookup(holder.dataset.relationship);
      if (!url) { unavailable(); return; }
      img.onerror = unavailable;
      img.src = url;
    } catch { unavailable(); }
  }
  function placeImage(container, image) {
    const holder = el("span", "word-inline-image");
    holder.dataset.relationship = image.relationship;
    if (Number.isFinite(image.width) && image.width > 0) holder.style.width = `${image.width}px`;
    if (image.width > 0 && image.height > 0) holder.style.aspectRatio = `${image.width}/${image.height}`;
    const img = el("img");
    img.alt = image.alt || "";
    img.decoding = "async";
    holder.append(img);
    container.append(holder);
    if (!observer) observer = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        void loadImage(target);
      }
    }, { root: scroller, rootMargin: "300px" });
    observer.observe(holder);
  }
  function add(container, blocks) {
    let list;
    for (const block of blocks) {
      if (block.type === "table") {
        list = null;
        const wrap = el("div", "doc-word-table");
        const table = el("table");
        if (block.column_widths?.length) {
          const group = el("colgroup");
          const total = block.column_widths.reduce((sum, width) => sum + width, 0);
          for (const width of block.column_widths) {
            const col = el("col");
            col.style.width = `${100 * width / total}%`;
            group.append(col);
          }
          table.append(group);
        }
        const body = table.createTBody();
        for (const { cells } of block.rows) {
          const row = body.insertRow();
          for (const cell of cells) {
            const td = row.insertCell();
            if (cell.colspan > 1) td.colSpan = cell.colspan;
            if (cell.rowspan > 1) td.rowSpan = cell.rowspan;
            if (color(cell.background)) td.style.backgroundColor = cell.background;
            add(td, cell.blocks || []);
          }
        }
        wrap.append(table);
        container.append(wrap);
        continue;
      }
      const heading = /^heading([1-6])$/.exec(block.style);
      const bullet = block.style === "list";
      if (!bullet) list = null;
      else if (!list || list.localName !== (block.list_kind === "number" ? "ol" : "ul")) {
        list = el(block.list_kind === "number" ? "ol" : "ul");
        container.append(list);
      }
      const node = el(bullet ? "li" : heading ? `h${heading[1]}` : block.style === "title" ? "h1" : "p");
      node.dataset.lineNo = block.start_line;
      node.dataset.endLine = block.end_line;
      node.dir = "auto";
      if (["left", "right", "center", "justify"].includes(block.align)) node.style.textAlign = block.align;
      let offset = doc.lines[block.start_line - 1]?.start_offset ?? 0;
      for (const run of block.runs ?? []) {
        if (run.image?.relationship) placeImage(node, run.image);
        if (!run.text) continue;
        let parent = node;
        for (const [enabled, tag] of [[run.bold, "strong"], [run.italic, "em"], [run.underline, "u"]]) {
          if (!enabled) continue;
          const style = el(tag);
          parent.append(style);
          parent = style;
        }
        if (color(run.color)) {
          const span = el("span");
          span.style.color = run.color;
          parent.append(span);
          parent = span;
        }
        offset += appendCitedText(parent, run.text, offset, anchor);
      }
      (list || container).append(node);
    }
  }
  add(paper, doc.preview.blocks);
  scroller.append(paper);
  return () => observer?.disconnect();
}
