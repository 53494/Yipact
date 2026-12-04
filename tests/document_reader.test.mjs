import test from "node:test";
import assert from "node:assert/strict";
import { locateCitation, pointLength, sourceText } from "../frontend/js/document_citation.js";

function documentWith(text) {
  let offset = 0;
  const lines = text.split("\n").map((line, index) => {
    const start = offset;
    offset += pointLength(line) + 1;
    return { text: line, line_no: index + 1, start_offset: start, end_offset: offset - 1 };
  });
  return { lines, chunks: [] };
}

test("source slices preserve exact newline and supplementary character offsets", () => {
  const source = "港📦\n\nFOB 上海\n";
  const doc = documentWith(source), characters = [...source];
  for (let start = 0; start <= characters.length; start++) {
    for (let end = start; end <= characters.length; end++) {
      assert.equal(sourceText(doc, start, end), characters.slice(start, end).join(""));
    }
  }
});

test("a legacy chunk identifies the correct occurrence of a repeated quotation", () => {
  const doc = documentWith("FOB 上海\n📦 FOB 上海");
  const line = doc.lines[1];
  doc.chunks = [{ chunk_id: "c2", start_offset: line.start_offset, end_offset: line.end_offset }];
  const found = locateCitation(doc, { chunk_id: "c2", excerpt: "FOB 上海" });
  assert.deepEqual(found, { start: line.start_offset + 2, end: line.end_offset, first: 2, last: 2 });
});

test("a broad fallback anchor highlights only the returned verbatim match", () => {
  const doc = documentWith("产品 📦\n付款条款\n上海港装运");
  const found = locateCitation(doc, {
    start_offset: 0, end_offset: doc.lines.at(-1).end_offset, matched_text: "付款条款",
  });
  assert.equal(found.first, 2);
  assert.equal(found.last, 2);
  assert.equal(sourceText(doc, found.start, found.end), "付款条款");
  assert.equal(locateCitation(doc, { excerpt: "missing" }), null);
});
