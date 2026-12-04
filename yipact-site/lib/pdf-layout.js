function itemBox(item, font, viewport) {
  const [a, b, c, d, x, y] = item.transform;
  const h = Math.hypot(c, d), w = Math.hypot(a, b);
  if (!h || !w) return null;
  const ascent = Number.isFinite(font?.ascent) ? font.ascent : 0.8;
  const descent = Number.isFinite(font?.descent) ? font.descent : -0.2;
  const vertical = font?.vertical || item.dir === "ttb";
  const dx = vertical ? -c / h * item.height : a / w * item.width;
  const dy = vertical ? -d / h * item.height : b / w * item.width;
  const upX = vertical ? a / w * h : c, upY = vertical ? b / w * h : d;
  const corners = [[x, y], [x + dx, y + dy]].flatMap(([px, py]) =>
    [descent, ascent].map(r => viewport.convertToViewportPoint(px + upX * r, py + upY * r)));
  const bound = value => Math.min(1, Math.max(0, value));
  const xs = corners.map(p => bound(p[0] / viewport.width)), ys = corners.map(p => bound(p[1] / viewport.height));
  const left = Math.min(...xs), top = Math.min(...ys);
  const box = [left, top, Math.max(...xs) - left, Math.max(...ys) - top];
  if (!box.every(Number.isFinite) || !box[2] || !box[3]) return null;
  const horizontal = Math.abs(corners[0][1] - corners[2][1]) < 0.1 && corners[2][0] > corners[0][0];
  return {box: box.map(v => Math.round(v * 1e6) / 1e6),
    ...(horizontal && ["ltr", "rtl"].includes(item.dir) ? {dir: item.dir} : {})};
}

export async function readPdfLayout(bytes, readAsset) {
  const {getDocument} = await import("unpdf/pdfjs");
  class BundledFontData {
    async fetch({kind, filename}) {
      const folder = {cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts"}[kind];
      if (!folder || !/^[\w.-]+$/.test(filename)) throw new Error("Unknown PDF font resource");
      return readAsset(`/js/vendor/pdfjs/${folder}/${filename}`);
    }
  }
  // PDF.js can transfer/detach its input. Keep the original upload intact.
  const task = getDocument({data: bytes.slice(), isEvalSupported: false, useSystemFonts: false,
    useWasm: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableFontFace: true,
    ...(readAsset ? {BinaryDataFactory: BundledFontData, useWorkerFetch: false, cMapPacked: true} : {})});
  try {
    const document = await task.promise;
    const pages = [], texts = [];
    let offset = 0, remaining = 20 * 1024 * 1024;
    for (let page_no = 1; page_no <= document.numPages; page_no++) {
      const page = await document.getPage(page_no);
      const viewport = page.getViewport({scale: 1});
      const layout = {page_no, width: viewport.width, height: viewport.height, spans: []};
      pages.push(layout);
      if (remaining <= 0) {
        page.cleanup();
        continue;
      }
      const {items, styles} = await page.getTextContent();
      const parts = [];
      const start = texts.length ? offset + 1 : 0;
      let pos = start;
      for (const item of items) {
        if (typeof item.str !== "string") continue;
        if (remaining <= 0) break;
        let text = item.str.replace(/\r\n?/g, "\n").slice(0, remaining);
        if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
        const size = /[\uD800-\uDBFF]/.test(text) ? [...text].length : text.length;
        if (size) {
          const region = itemBox(item, styles[item.fontName], viewport);
          if (region) layout.spans.push({start_offset: pos, end_offset: pos + size, ...region});
          parts.push(text);
          pos += size;
          remaining -= text.length;
        }
        if (item.hasEOL && remaining > 0) { parts.push("\n"); pos++; remaining--; }
      }
      const text = parts.join("").replace(/\n+$/, "");
      if (text) {
        texts.push(text);
        layout.start_offset = start;
        offset = layout.end_offset = start + [...text].length;
      }
      page.cleanup();
    }
    const text = texts.join("\n");
    return {text: text.trim() ? text : "", pages};
  } finally {
    // In the pinned PDF.js version destroy() belongs to the loading task.
    await task.destroy().catch(() => {});
  }
}
