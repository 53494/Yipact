import { el, icon } from "./icons.js";
import { t } from "./i18n.js";
import { locateCitation, sourceText } from "./document_citation.js";
import { renderSheet, renderText, renderWord } from "./document_formats.js";

const formatIcons = { pdf: "fileText", docx: "notebook", md: "markdown", txt: "fileText", csv: "table", json: "code" };

function action(key, glyph, label, click) {
  const button = el("button", "doc-action");
  button.type = "button";
  button.dataset.viewerAction = key;
  button.append(icon(glyph));
  if (label) button.append(el("span"));
  button.onclick = click;
  return button;
}

function localized(tag, cls, key) {
  const node = el(tag, cls, t(`viewer.${key}`));
  node.dataset.viewerText = key;
  return node;
}

export function renderDocumentView(panel, doc, ref, backToNotes) {
  const anchor = locateCitation(doc, ref);
  const type = doc.file_type;
  const bar = el("header", "doc-breadcrumb"), identity = el("div", "doc-path");
  const badge = el("span", "doc-kind");
  badge.dataset.type = type;
  badge.append(icon(formatIcons[type] || "fileText"));
  const name = el("strong", "doc-path-name", doc.filename);
  name.title = doc.filename;
  name.dir = "auto";
  identity.append(badge, name, el("span", "doc-type", type.toUpperCase()));
  bar.append(identity, action("back", "chevronLeft", true, backToNotes));
  const location = el("div", "doc-location");
  const label = el("span", "doc-location-label");
  label.setAttribute("role", "status");
  const controls = el("div", "pdf-tools");
  controls.hidden = true;
  const tools = el("div", "doc-reader-tools");
  const scroller = el("div", `doc-scroll doc-scroll-${type}`);
  scroller.tabIndex = 0;
  let target, page, releaseFormat, refreshFormat, cancelled = false, pending = 0;
  let operation = new AbortController();

  function center() {
    if (!target?.isConnected || !scroller.contains(target)) return;
    const rect = target.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const top = scroller.scrollTop + rect.top - view.top - (scroller.clientHeight - Math.min(rect.height, scroller.clientHeight)) / 2;
    scroller.scrollTop = Math.max(0, top);
    if (rect.right > view.right || rect.left < view.left) {
      scroller.scrollLeft += rect.left - view.left - (scroller.clientWidth - Math.min(rect.width, scroller.clientWidth)) / 2;
    }
  }
  if (anchor) location.append(label, action("center", "crosshair", false, center));
  tools.append(location, controls);
  panel.replaceChildren(bar, tools, scroller);

  function refreshLocale() {
    scroller.setAttribute("aria-label", t("viewer.reader", { name: doc.filename }));
    for (const node of panel.querySelectorAll("[data-viewer-action]")) {
      node.title = t(`viewer.${node.dataset.viewerAction}`);
      node.setAttribute("aria-label", node.title);
      const caption = node.querySelector("span");
      if (caption) caption.textContent = node.title;
    }
    for (const node of panel.querySelectorAll("[data-viewer-text]")) node.textContent = t(`viewer.${node.dataset.viewerText}`);
    if (anchor) {
      const row = anchor.first === anchor.last ? anchor.first : `${anchor.first}–${anchor.last}`;
      label.textContent = page ? t("viewer.citedPage", { page }) : type === "csv" ? t("viewer.citedRow", { row }) : t("viewer.source");
    }
    tools.hidden = !anchor && controls.hidden;
    refreshFormat?.();
  }
  function located(element, pageNumber) {
    if (cancelled || !anchor) return;
    page = pageNumber;
    target = element || scroller.querySelector("mark.doc-ref-hit");
    if (!target) {
      const visibleSource = sourceText(doc, anchor.start, Math.min(anchor.end, anchor.start + 1000));
      // A Markdown reference can point at hidden syntax. An older PDF can
      // lack page coordinates. Show the cited source wording in either case.
      const quote = el("blockquote", "doc-quote-fallback");
      target = el("mark", "doc-ref-hit", visibleSource);
      quote.append(target);
      const owners = Array.from(scroller.querySelectorAll("[data-line-no]"));
      const block = owners.reverse().find(node => +node.dataset.lineNo <= anchor.first && +(node.dataset.endLine || node.dataset.lineNo) >= anchor.first);
      if (block) block.after(quote);
      else scroller.prepend(quote);
    }
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(center);
    refreshLocale();
  }
  function fallback(originalError = false) {
    if (cancelled) return;
    if (originalError) {
      operation.abort();
      refreshFormat = null;
      page = null;
    }
    controls.hidden = true;
    controls.replaceChildren();
    scroller.replaceChildren();
    if (type === "pdf" || type === "docx") {
      const status = el("div", "doc-format-status");
      if (originalError) {
        status.append(localized("span", "", "failed"), action("retry", "refresh", true, readPdf));
      } else if (doc.lines.length) status.append(localized("span", "", "extracted"));
      if (status.childElementCount) scroller.append(status);
    }
    if (doc.lines.length) releaseFormat = renderText(scroller, doc, anchor);
    else scroller.append(localized("p", "doc-status", "empty"));
    located();
    refreshLocale();
  }
  async function readPdf() {
    releaseFormat?.();
    operation.abort();
    operation = new AbortController();
    const signal = operation.signal;
    scroller.replaceChildren(localized("p", "doc-status", "loading"));
    refreshLocale();
    try {
      const { renderPdf } = await import("./document_pdf.js");
      if (signal.aborted) return;
      refreshFormat = await renderPdf({ doc, anchor, toolbar: controls, scroller, signal,
        onLocated: located, onError: () => { if (!signal.aborted) fallback(true); } });
      if (!signal.aborted) refreshLocale();
    } catch {
      if (!signal.aborted) fallback(true);
    }
  }
  async function readMarkdown() {
    try {
      const { renderMarkdown } = await import("./document_markdown.js");
      if (cancelled) return;
      renderMarkdown(scroller, doc, anchor);
      located();
    } catch {
      fallback();
    }
  }
  if (type === "pdf" && doc.preview?.original_url) void readPdf();
  else if (type === "docx" && doc.preview?.blocks?.length) {
    releaseFormat = renderWord(scroller, doc, anchor, operation.signal);
    located();
  } else if (type === "csv" && doc.lines.length) {
    releaseFormat = renderSheet(scroller, doc, anchor);
    located();
  } else if (type === "md" && doc.lines.length) void readMarkdown();
  else fallback();
  refreshLocale();
  function release() {
    cancelled = true;
    cancelAnimationFrame(pending);
    operation.abort();
    releaseFormat?.();
  }
  release.refreshLocale = refreshLocale;
  return release;
}
