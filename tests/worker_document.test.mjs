import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readPdfLayout } from "../yipact-site/lib/pdf-layout.js";

// Construct a real page tree and xref. The second page uses a resident CJK
// font without ToUnicode, as produced by several contract-export tools.
function samplePdf() {
  const stream = value => `<< /Length ${value.length} >>\nstream\n${value}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 480] /Resources << /XObject << /Im 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 480] /Resources << /Font << /F 7 0 R >> >> /Contents 10 0 R >>",
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\n333333>\nendstream",
    stream("q 300 0 0 480 0 0 cm /Im Do Q"),
    "<< /Type /Font /Subtype /Type0 /BaseFont /Heiti /Encoding /UniGB-UTF16-H /DescendantFonts [8 0 R] >>",
    "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Heiti /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 5 >> /FontDescriptor 9 0 R >>",
    "<< /Type /FontDescriptor /FontName /Heiti /FontBBox [-200 -200 1200 1200] /Flags 4 /ItalicAngle 0 /Ascent 1000 /Descent -200 /StemV 80 >>",
    stream("BT /F 12 Tf 1 0 0 1 40 400 Tm <00330030002500205B9A91D1> Tj ET"),
  ];
  const offsets = [];
  let pdf = "%PDF-1.7\n";
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index+1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length, count = objects.length + 1;
  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (const pos of offsets) pdf += `${String(pos).padStart(10, "0")} 00000 n \n`;
  return new TextEncoder().encode(pdf + `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test("worker retains the PDF, extracts resident CJK fonts and anchors to the correct original page", async () => {
  const bytes = samplePdf(), original = bytes.slice();
  const readAsset = filename => readFile(new URL("../frontend" + filename, import.meta.url));
  const {text, pages} = await readPdfLayout(bytes, readAsset);
  assert.deepEqual(bytes, original);
  assert.equal(text, "30% 定金");
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0].spans, []);
  assert.equal(pages[1].start_offset, 0);
  assert.equal(pages[1].end_offset, [...text].length);
  const hit = pages[1].spans.find(s => s.start_offset <= 4 && s.end_offset > 4);
  assert.ok(hit);
  const [x, y, w, h] = hit.box;
  assert.ok(x>0 && x+w<=1 && y>0 && y+h<=1);
});
