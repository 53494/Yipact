import { check, first, rows, stmt } from "./common.js";

const mimeTypes = {
  pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown", csv: "text/csv", json: "application/json", txt: "text/plain",
};
const binaryPart = 192 * 1024;
const textPart = 128 * 1024;

function encode(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

export function assetStatements(db, id, bytes, preview) {
  const statements = [];
  const insert = (kind, part, content) => statements.push(stmt(db,
    "INSERT INTO document_assets(doc,kind,part,content) VALUES(?,?,?,?)", id, kind, part, content));
  // Small independent bindings fit D1 row limits, including multibyte layout text.
  for (let i = 0; i < bytes.length || !i; i += binaryPart) {
    insert("original", i / binaryPart, encode(bytes.subarray(i, i + binaryPart)));
  }
  const layout = JSON.stringify(preview);
  let start = 0, part = 0;
  while (start < layout.length) {
    let end = Math.min(start + textPart, layout.length);
    if (end < layout.length && /[\uD800-\uDBFF]/.test(layout[end - 1])) end--;
    insert("layout", part++, layout.slice(start, end));
    start = end;
  }
  return statements;
}

export async function previewFor(db, code, id) {
  const parts = await rows(db, "SELECT content FROM document_assets WHERE doc=? AND kind='layout' ORDER BY part", id);
  if (!parts.length) return null;
  return {...JSON.parse(parts.map(p => p.content).join("")), original_url: `/api/meetings/${code}/documents/${id}/original`};
}

export async function originalFile(db, code, id) {
  const row = await first(db, "SELECT info FROM docs WHERE id=? AND code=?", id, code);
  check(row, 404, "找不到会议资料。");
  const {filename, size_bytes} = JSON.parse(row.info);
  const batch = (part) => rows(db, "SELECT part,content FROM document_assets WHERE doc=? AND kind='original' AND part>=? ORDER BY part LIMIT 4", id, part);
  let cursor = 0, pending = await batch(cursor);
  check(pending.length, 404, "这份历史资料未保存原文件。");
  const stream = new ReadableStream({async pull(controller) {
    if (!pending.length) pending = await batch(cursor);
    if (!pending.length) { controller.close(); return; }
    const row = pending.shift();
    cursor = row.part + 1;
    controller.enqueue(Uint8Array.from(atob(row.content), c => c.charCodeAt(0)));
    if (cursor * binaryPart >= size_bytes) controller.close();
  }});
  return new Response(stream, {headers: {
    "Content-Type": mimeTypes[filename.split(".").pop().toLowerCase()],
    "Content-Length": String(size_bytes), "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16))}`,
    "X-Content-Type-Options": "nosniff"
  }});
}
