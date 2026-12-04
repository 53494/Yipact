import { el, icon } from "./icons.js";
import { t } from "./i18n.js";
import { originalFile } from "./document_original.js";
import { sourceText, slicePoints } from "./document_citation.js";
import { getDocument, GlobalWorkerOptions, TextLayer } from "./vendor/pdfjs/pdf.min.js";

const assets = new URL("./vendor/pdfjs/", import.meta.url);
GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.js", assets).href;

function intersects(span, anchor) {
  return anchor && span.end_offset > anchor.start && span.start_offset < anchor.end;
}

function percentBox(node, [x, y, width, height]) {
  Object.assign(node.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });
}

// Extraction and display engines may segment a page differently. Use the
// server's word/item rectangle to disambiguate repeated text. When the browser
// has the same glyph sequence, measure the exact substring on its text layer.
function refineHit(hit, span, frame, divs, doc, anchor) {
  const full = sourceText(doc, span.start_offset, span.end_offset);
  if (!full) return;
  const from = slicePoints(full, 0, Math.max(0, anchor.start - span.start_offset)).length;
  const to = slicePoints(full, 0, anchor.end - span.start_offset).length;
  const [x, y, w, h] = span.box;
  const page = frame.getBoundingClientRect();
  const expected = { x: page.x + (x + w / 2) * page.width, y: page.y + (y + h / 2) * page.height };
  let best, bestDistance = Infinity;
  for (const div of divs) {
    const text = div.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE || !text.data.includes(full)) continue;
    const box = div.getBoundingClientRect();
    if (box.right < expected.x - 4 || box.left > expected.x + 4 || box.bottom < expected.y - 4 || box.top > expected.y + 4) continue;
    const range = document.createRange();
    for (let at = text.data.indexOf(full); at >= 0; at = text.data.indexOf(full, at + full.length)) {
      range.setStart(text, at);
      range.setEnd(text, at + full.length);
      const rect = range.getBoundingClientRect();
      const distance = Math.hypot(rect.x + rect.width / 2 - expected.x, rect.y + rect.height / 2 - expected.y);
      if (distance >= bestDistance || distance > Math.max(6, rect.height)) continue;
      bestDistance = distance;
      range.setStart(text, at + from);
      range.setEnd(text, at + to);
      best = range.getBoundingClientRect();
    }
  }
  if (best?.width && best.height) percentBox(hit, [(best.x - page.x) / page.width, (best.y - page.y) / page.height, best.width / page.width, best.height / page.height]);
}

function button(key, glyph, fn) {
  const node = el("button", "doc-action");
  node.type = "button";
  node.dataset.viewerButton = key;
  node.onclick = fn;
  node.append(icon(glyph));
  return node;
}

export async function renderPdf({ doc, anchor, scroller, toolbar, signal, onLocated, onError }) {
  const blob = await originalFile(doc, signal);
  // PDF.js transfers its byte array to a worker. A Blob can be safely reused
  // for successive jumps without another authenticated download.
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const task = getDocument({ data: bytes, isEvalSupported: false, useWasm: false,
    cMapUrl: new URL("cmaps/", assets).href, cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/", assets).href,
    wasmUrl: new URL("decoders/", assets).href, canvasMaxAreaInBytes: 64 * 1024 * 1024 });
  // A password-protected original cannot be painted until it is unlocked.
  // Leave the task's password callback unset so the failure reaches the reader.
  signal.addEventListener("abort", () => { void task.destroy().catch(() => {}); }, { once: true });
  const pdf = await task.promise;
  signal.throwIfAborted();
  const stack = el("div", "pdf-stack");
  stack.dir = "ltr";
  scroller.replaceChildren(stack);
  const records = [], visible = new Set();
  const firstSize = doc.preview.pages?.[0] ?? { width: 595, height: 842 };
  let zoom = 1, current = 1, scrollFrame = 0, focus, citedPage;
  const count = el("span", "pdf-count");
  count.dir = "ltr";
  function go(number) {
    const record = records[number - 1];
    if (!record) return;
    scroller.scrollTop += record.figure.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  }
  function setZoom(amount) {
    zoom = Math.min(3, Math.max(1, zoom + amount));
    stack.style.setProperty("--pdf-zoom", zoom);
    // ResizeObserver re-renders only the visible page canvases.
    go(current);
    updateControls();
  }
  const prev = button("prev", "chevronLeft", () => go(current - 1));
  const next = button("next", "chevronRight", () => go(current + 1));
  const minus = button("smaller", "minus", () => setZoom(-0.5));
  const plus = button("larger", "plus", () => setZoom(0.5));
  toolbar.replaceChildren(prev, count, next, el("span", "pdf-tools-divider"), minus, plus);
  toolbar.hidden = false;
  function updateControls() {
    count.textContent = `${current} / ${pdf.numPages}`;
    count.setAttribute("aria-label", t("viewer.pageOf", { page: current, total: pdf.numPages }));
    prev.disabled = current <= 1;
    next.disabled = current >= pdf.numPages;
    minus.disabled = zoom <= 1;
    plus.disabled = zoom >= 3;
  }
  function clearPage(record) {
    record.generation++;
    record.paint?.cancel();
    record.text?.cancel();
    record.paint = record.text = null;
    if (record.canvas) record.canvas.width = record.canvas.height = 0;
    record.canvas = null;
    record.paintWidth = 0;
    record.frame.querySelectorAll("canvas,.pdf-text-layer").forEach(node => node.remove());
  }
  async function paint(record) {
    const width = record.frame.clientWidth;
    if (!width || record.paintWidth === width) return;
    clearPage(record);
    const generation = record.generation;
    record.paintWidth = width;
    const outdated = () => signal.aborted || record.generation !== generation;
    try {
      const page = await pdf.getPage(record.number);
      if (outdated()) return;
      const originalViewport = page.getViewport({ scale: 1 });
      record.frame.style.aspectRatio = `${originalViewport.width} / ${originalViewport.height}`;
      const viewport = page.getViewport({ scale: width / originalViewport.width });
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (viewport.width * viewport.height)), 8192 / Math.max(viewport.width, viewport.height));
      const canvas = el("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.width = Math.max(1, Math.ceil(viewport.width * dpr));
      canvas.height = Math.max(1, Math.ceil(viewport.height * dpr));
      record.canvas = canvas;
      record.frame.prepend(canvas);
      record.paint = page.render({ canvas, viewport, transform: [dpr, 0, 0, dpr, 0, 0] });
      await record.paint.promise;
      if (outdated()) return;
      canvas.dataset.painted = "true";
      const layer = el("div", "pdf-text-layer");
      layer.style.setProperty("--total-scale-factor", viewport.scale * page.userUnit);
      record.frame.append(layer);
      record.text = new TextLayer({ textContentSource: page.streamTextContent(), viewport, container: layer });
      await record.text.render();
      if (outdated()) return;
      for (const [hit, span] of record.hits) refineHit(hit, span, record.frame, record.text.textDivs, doc, anchor);
    } catch (error) {
      if (!outdated() && error.name !== "RenderingCancelledException") {
        // A readable canvas remains useful if optional selectable text fails.
        if (!record.canvas?.dataset.painted) onError(error);
      }
    }
  }
  for (let number = 1; number <= pdf.numPages; number++) {
    const info = doc.preview.pages?.[number - 1];
    const figure = el("figure", "pdf-figure");
    const frame = el("div", "pdf-page");
    frame.style.aspectRatio = `${info?.width || firstSize.width} / ${info?.height || firstSize.height}`;
    const caption = el("figcaption", "pdf-caption");
    caption.dataset.viewerPage = number;
    figure.append(frame, caption);
    stack.append(figure);
    const hits = [];
    for (const span of info?.spans ?? []) {
      if (!intersects(span, anchor) || !Array.isArray(span.box)) continue;
      const hit = el("mark", "pdf-hit doc-ref-hit");
      hit.setAttribute("aria-hidden", "true");
      let [x, y, w, h] = span.box;
      if (span.dir === "ltr" || span.dir === "rtl") {
        const length = span.end_offset - span.start_offset;
        const start = Math.max(0, anchor.start - span.start_offset) / length;
        const end = Math.min(length, anchor.end - span.start_offset) / length;
        x += w * (span.dir === "rtl" ? 1 - end : start);
        w *= end - start;
      }
      percentBox(hit, [x, y, w, h]);
      frame.append(hit);
      hits.push([hit, span]);
      if (!focus) { focus = hit; citedPage = number; }
    }
    records.push({ figure, frame, hits, number, generation: 0, paintWidth: 0 });
  }
  if (anchor && !focus) {
    const info = doc.preview.pages?.find(page => intersects(page, anchor));
    citedPage = info?.page_no;
    focus = records[citedPage - 1]?.frame;
  }
  function onScroll() {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const y = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.4;
      let lo = 0, hi = records.length - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (records[mid].figure.getBoundingClientRect().bottom < y) lo = mid + 1;
        else hi = mid;
      }
      current = lo + 1;
      updateControls();
    });
  }
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const record = records[Number(target.dataset.page) - 1];
      if (visible.has(record)) void paint(record);
    }
  });
  const visibility = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const record = records[Number(target.dataset.page) - 1];
      if (isIntersecting) { visible.add(record); void paint(record); }
      else if (visible.delete(record)) clearPage(record);
    }
  }, { root: scroller, rootMargin: "125px 0px" });
  for (const record of records) {
    record.frame.dataset.page = record.number;
    visibility.observe(record.frame);
    resize.observe(record.frame);
  }
  scroller.addEventListener("scroll", onScroll, { passive: true, signal });
  function refreshLocale() {
    for (const node of toolbar.querySelectorAll("[data-viewer-button]")) {
      node.title = t(`viewer.${node.dataset.viewerButton}`);
      node.setAttribute("aria-label", node.title);
    }
    for (const { figure, number } of records) figure.lastChild.textContent = t("viewer.page", { page: number });
    updateControls();
  }
  signal.addEventListener("abort", () => {
    cancelAnimationFrame(scrollFrame);
    resize.disconnect();
    visibility.disconnect();
    for (const record of visible) clearPage(record);
  }, { once: true });
  refreshLocale();
  onLocated(focus, citedPage);
  return refreshLocale;
}
