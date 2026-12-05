import io
import unittest

import pymupdf
from docx import Document as WordDocument
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, RGBColor

from backend.document_rag.indexer import DocumentStore
from backend.document_rag.viewer import build_document_view, resolve_ref_anchor


class DocumentViewTests(unittest.IsolatedAsyncioTestCase):
    async def test_pdf_page_boxes_follow_canonical_text_across_an_image_only_page(self):
        with pymupdf.open() as pdf:
            first = pdf.new_page()
            first.insert_text((40, 60), "Invoice 24")
            image = first.get_pixmap()
            scan = pdf.new_page()
            scan.insert_image(scan.rect, pixmap=image)
            last = pdf.new_page()
            last.insert_text((80, 130), "30% deposit")
            last.set_rotation(90)
            data = pdf.tobytes(garbage=4, deflate=True)
        store = DocumentStore()
        doc = await store.prepare("host", "terms.pdf", data)
        store.save(doc, "123456789")
        view = build_document_view(doc)
        self.assertEqual(doc.original, data)
        pages = view.preview["pages"]
        self.assertEqual([p["page_no"] for p in pages], [1, 2, 3])
        self.assertEqual(pages[1]["spans"], [])
        self.assertIn("30% deposit", view.full_text[pages[2]["start_offset"]:pages[2]["end_offset"]])
        hit = resolve_ref_anchor(doc, "c1", "deposit")
        span, = [s for s in pages[2]["spans"] if s["start_offset"] == hit["start_offset"]]
        self.assertEqual(view.full_text[span["start_offset"]:span["end_offset"]], "deposit")
        x, y, w, h = span["box"]
        self.assertTrue(0 <= x < x + w <= 1 and 0 <= y < y + h <= 1)
        self.assertEqual(view.preview["original_url"], f"/api/meetings/123456789/documents/{doc.info.doc_id}/original?round_id=1")
        self.assertNotIn("preview", store.list_documents("123456789")[0])

    async def test_word_styles_and_merged_cells_keep_citable_paragraphs(self):
        word = WordDocument()
        word.add_heading("Trade terms", level=2)
        table = word.add_table(rows=2, cols=2)
        table.cell(0, 0).merge(table.cell(1, 0)).text = "📦"
        table.cell(0, 1).text = "Payment"
        cell = table.cell(1, 1)
        shading = OxmlElement("w:shd")
        shading.set(qn("w:fill"), "EFF5FF")
        cell._tc.get_or_add_tcPr().append(shading)
        para = cell.paragraphs[0]
        run = para.add_run("Deposit ")
        run.bold = True
        run.font.color.rgb = RGBColor.from_string("234567")
        image = pymupdf.Pixmap(pymupdf.csRGB, 2, 1, bytes([12,34,56] * 2), 0).tobytes("png")
        picture = run.add_picture(io.BytesIO(image), width=Inches(1))
        picture._inline.docPr.set("descr", "Product photo")
        para.add_run("30%\nBalance 70%").italic = True
        output = io.BytesIO()
        word.save(output)
        doc = await DocumentStore().prepare("host", "terms.docx", output.getvalue())
        view = build_document_view(doc)
        heading, table = view.preview["blocks"]
        self.assertEqual(heading["style"], "heading2")
        self.assertEqual(len(table["column_widths"]), 2)
        self.assertEqual(*table["column_widths"])
        self.assertEqual(table["rows"][0]["cells"][0]["rowspan"], 2)
        cell = table["rows"][1]["cells"][0]
        self.assertEqual(cell["background"], "#EFF5FF")
        paragraph = cell["blocks"][0]
        self.assertTrue(paragraph["runs"][0]["bold"])
        self.assertEqual(paragraph["runs"][0]["color"], "#234567")
        picture_run = paragraph["runs"][1]
        self.assertEqual(picture_run["text"], "")
        self.assertEqual(picture_run["image"]["width"], 96)
        self.assertEqual(picture_run["image"]["alt"], "Product photo")
        self.assertTrue(picture_run["image"]["relationship"].startswith("rId"))
        self.assertTrue(paragraph["runs"][2]["italic"])
        lines = view.lines[paragraph["start_line"] - 1:paragraph["end_line"]]
        self.assertEqual([line.text for line in lines], ["Deposit 30%", "Balance 70%"])
        ref = resolve_ref_anchor(doc, "c1", "Balance 70%")
        self.assertEqual(ref["start_line"], paragraph["end_line"])

    async def test_csv_display_cells_preserve_line_breaks_mapped_into_search_text(self):
        doc = await DocumentStore().prepare("host", "quote.csv", '品名,报价\r\n"📦,\r\n箱\r\n",30'.encode())
        view = build_document_view(doc)
        self.assertEqual(view.csv_display_rows[1], ["📦,\n箱\n", "30"])
        self.assertEqual(view.lines[1].text, "📦, 箱  | 30")
        ref = resolve_ref_anchor(doc, "c1", "30")
        self.assertEqual(view.full_text[ref["start_offset"]:ref["end_offset"]], "30")

    async def test_supported_formats_share_document_line_and_chunk_coordinates(self):
        word = WordDocument()
        word.add_paragraph("Dispatch")
        word.add_paragraph("FOB Shanghai")
        output = io.BytesIO()
        word.save(output)
        with pymupdf.open() as pdf:
            page = pdf.new_page()
            page.insert_text((72, 72), "Dispatch\nFOB Shanghai")
            pdf_bytes = pdf.tobytes()
        cases = [
            ("offer.TXT", "📦报价\r\n第二行\r\n\r\nFOB Shanghai".encode(), "第二行\n\nFOB Shanghai"),
            ("offer.md", b"# Dispatch\n\n- FOB Shanghai", "Dispatch\n\n- FOB Shanghai"),
            ("offer.csv", b'Port,Term\r\n"Shanghai, CN | CNY",FOB', "Shanghai, CN | CNY | FOB"),
            ("offer.json", '{"port":"上海","term":"FOB"}'.encode(), "上海"),
            ("offer.docx", output.getvalue(), "Dispatch\nFOB Shanghai"),
            ("offer.pdf", pdf_bytes, "FOB Shanghai"),
        ]
        for filename, data, expected in cases:
            with self.subTest(filename=filename):
                document = await DocumentStore().prepare("host", filename, data)
                view = build_document_view(document)
                self.assertEqual(view.file_type, filename.split(".")[-1].lower())
                self.assertIn(expected, view.full_text)
                self.assertEqual(view.line_count, len(view.lines))
                if view.file_type == "csv":
                    self.assertEqual(view.csv_rows, [["Port", "Term"], ["Shanghai, CN | CNY", "FOB"]])
                    self.assertEqual(view.csv_headers, view.csv_rows[0])
                self.assertEqual(len(view.chunks), len(document.chunks))
                self.assertTrue(view.chunks)
                self.assertEqual("\n".join(line.text for line in view.lines), view.full_text)
                for number, line in enumerate(view.lines, 1):
                    self.assertEqual(line.line_no, number)
                    self.assertEqual(view.full_text[line.start_offset:line.end_offset], line.text)
                    self.assertEqual(line.start_offset, 0 if number == 1 else view.lines[number - 2].end_offset + 1)
                for span, chunk in zip(view.chunks, document.chunks, strict=True):
                    self.assertEqual(span.chunk_id, chunk.chunk_id)
                    self.assertEqual(view.full_text[span.start_offset:span.end_offset], chunk.text)
                    self.assertEqual(span.start_line, 1 + view.full_text.count("\n", 0, span.start_offset))
                    self.assertEqual(span.end_line, 1 + view.full_text.count("\n", 0, span.end_offset - 1))

    async def test_anchor_matching_levels_and_unknown_chunk_scan(self):
        text = "报价📦\n订单号 A100\n装运条件 FOB Shanghai\n到货    后付款\n三十天内。\n完"
        doc = await DocumentStore().prepare("host", "offer.txt", text.encode())
        chunk = doc.chunks[0]
        for chunk_id, excerpt, expected, first, last in [
            (chunk.chunk_id, "订单号 A100", "订单号 A100", 2, 2),
            (chunk.chunk_id, "到货 后付款 三十天内。", "到货    后付款\n三十天内。", 4, 5),
            ("old-id", "FOB Shanghai", "FOB Shanghai", 3, 3),
        ]:
            with self.subTest(excerpt=excerpt):
                hit = resolve_ref_anchor(doc, chunk_id, excerpt)
                self.assertEqual((hit["start_line"], hit["end_line"]), (first, last))
                self.assertEqual(hit["matched_text"], expected)
                self.assertEqual(text[hit["start_offset"]:hit["end_offset"]], expected)
        clause = resolve_ref_anchor(doc, chunk.chunk_id, "dispatch elsewhere; FOB Shanghai; confirm freight")
        self.assertEqual((clause["start_line"], clause["end_line"]), (3, 3))
        self.assertIn("FOB Shanghai", clause["matched_text"])
        self.assertEqual(text[clause["start_offset"]:clause["end_offset"]], clause["matched_text"])

    async def test_repeated_quote_respects_chunk_and_fallback_uses_chunk_bounds(self):
        text = "\n".join(f"{n:04d} | delivery terms | ready" for n in range(100))
        doc = await DocumentStore().prepare("host", "clauses.txt", text.encode())
        chunk = doc.chunks[-1]
        self.assertGreater(chunk.start_offset, 0)
        hit = resolve_ref_anchor(doc, chunk.chunk_id, "delivery terms")
        self.assertEqual(hit["start_offset"], text.index("delivery terms", chunk.start_offset, chunk.end_offset))
        missing = resolve_ref_anchor(doc, chunk.chunk_id, "完全无关的摘录")
        for field in ("start_offset", "end_offset", "start_line", "end_line"):
            self.assertEqual(missing[field], getattr(chunk, field))
        self.assertEqual(missing["matched_text"], chunk.text.splitlines()[0].strip())

    async def test_pdf_without_selectable_text_has_empty_view(self):
        with pymupdf.open() as pdf:
            pdf.new_page()
            data = pdf.tobytes()
        doc = await DocumentStore().prepare("host", "scan.pdf", data)
        view = build_document_view(doc)
        self.assertEqual((view.line_count, view.lines, view.full_text, view.chunks), (0, [], "", []))
        self.assertFalse(any(resolve_ref_anchor(doc, "c1", "missing").values()))
