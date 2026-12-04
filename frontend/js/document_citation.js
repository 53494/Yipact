import { el } from "./icons.js";

// Retrieval offsets count Unicode code points. DOM and String.indexOf use UTF-16.
export function pointLength(text) {
  return /[\uD800-\uDBFF]/.test(text) ? Array.from(text).length : text.length;
}

export function slicePoints(text, start, end) {
  return /[\uD800-\uDBFF]/.test(text) ? Array.from(text).slice(start, end).join("") : text.slice(start, end);
}

export function lineAt(lines, offset) {
  let left = 0, right = lines.length - 1;
  while (left < right) {
    const middle = Math.ceil((left + right) / 2);
    if (lines[middle].start_offset <= offset) left = middle;
    else right = middle - 1;
  }
  return lines[left].line_no;
}

export function sourceText(doc, start, end) {
  if (start >= end) return "";
  const first = lineAt(doc.lines, start), last = lineAt(doc.lines, end - 1);
  // Include the empty last line when 'end' lands immediately after a newline.
  const finish = end > doc.lines[last - 1].end_offset ? last + 1 : last;
  return doc.lines.slice(first - 1, finish).map(line =>
    slicePoints(line.text, Math.max(0, start - line.start_offset), Math.max(0, end - line.start_offset))
  ).join("\n");
}

export function locateCitation(doc, ref) {
  if (!ref || !doc.lines?.length) return null;
  const limit = doc.lines.at(-1).end_offset;
  const chunk = doc.chunks?.find(item => item.chunk_id === ref.chunk_id);
  const anchored = Number.isInteger(ref.start_offset) && Number.isInteger(ref.end_offset)
    && ref.start_offset >= 0 && ref.end_offset <= limit && ref.end_offset > ref.start_offset;
  let start = anchored ? ref.start_offset : chunk?.start_offset ?? 0;
  let end = anchored ? ref.end_offset : chunk?.end_offset ?? limit;
  const quote = ref.matched_text || ref.excerpt;
  if (!anchored || (quote && pointLength(quote) !== end - start)) {
    const source = sourceText(doc, start, end);
    const index = quote ? source.indexOf(quote) : -1;
    if (index >= 0) {
      start += pointLength(source.slice(0, index));
      end = start + pointLength(quote);
    } else if (!anchored) {
      if (!chunk) return null;
      const first = /\S[^\n]*/u.exec(source);
      if (!first) return null;
      start += pointLength(source.slice(0, first.index));
      end = start + pointLength(first[0]);
    }
  }
  return { start, end, first: lineAt(doc.lines, start), last: lineAt(doc.lines, end - 1) };
}

export function appendCitedText(target, text, offset, anchor) {
  const size = pointLength(text);
  if (!anchor || anchor.end <= offset || anchor.start >= offset + size) {
    target.append(text);
    return size;
  }
  const start = Math.max(0, anchor.start - offset), end = Math.min(size, anchor.end - offset);
  target.append(slicePoints(text, 0, start), el("mark", "doc-ref-hit", slicePoints(text, start, end)), slicePoints(text, end));
  return size;
}
