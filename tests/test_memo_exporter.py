import io
import unittest
from concurrent.futures import ThreadPoolExecutor

import pymupdf
from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml.ns import qn

from backend.session_service.memo_exporter import export_memo


MEMO = """# 报价跟进

## 已确认

1. **定金** 30%
2. *首批*交货

> 尾款尚待买方确认。

```text
订单号 = "AB-350"
数量 < 500
```
"""


class MemoExportTests(unittest.TestCase):
    highlight_sample = (
        "合同 ==**定金** 与尾款== 另议，`a == b`。\n\n"
        "```python\nassert a == b\n```\n\n"
        "尚未闭合 ==保留"
    )

    def test_highlight_text_preserves_code_and_unmatched_delimiters(self):
        text = export_memo(self.highlight_sample, "txt").decode("utf-8")
        self.assertEqual(text, "合同 定金 与尾款 另议，a == b。\n\nassert a == b\n\n尚未闭合 ==保留")

    def test_highlight_word_only_marks_matching_runs(self):
        doc = Document(io.BytesIO(export_memo(self.highlight_sample, "docx")))
        yellow = [run for para in doc.paragraphs for run in para.runs
                  if run.font.highlight_color == WD_COLOR_INDEX.YELLOW]
        self.assertEqual([r.text for r in yellow], ["定金", " 与尾款"])
        self.assertTrue(yellow[0].bold)

    def test_highlight_pdf_has_color_behind_correct_words(self):
        with pymupdf.open(stream=export_memo(self.highlight_sample, "pdf")) as pdf:
            page = pdf[0]
            yellow = [d["rect"] for d in page.get_drawings() if d["fill"] and
                      tuple(round(c * 255) for c in d["fill"]) == (254, 240, 138)]
            self.assertTrue(yellow)
            for phrase, marked in (("定金", True), ("与尾款", True), ("另议", False), ("保留", False)):
                box, = page.search_for(phrase)
                center = (box.tl + box.br) / 2
                self.assertEqual(any(center in rect for rect in yellow), marked, phrase)
            self.assertIn("a == b", page.get_text().replace("\xa0", " "))

    def test_text_decodes_as_readable_utf8(self):
        txt = export_memo(MEMO, "txt").decode("utf-8")
        self.assertTrue(txt.startswith("报价跟进"))
        self.assertIn("1. 定金 30%", txt)
        self.assertIn("2. 首批交货", txt)
        self.assertIn("数量 < 500", txt)
        self.assertNotIn("**", txt)
        self.assertEqual(export_memo("", "txt"), b"")

    def test_word_round_trip_with_headings_bold_quotes_and_code(self):
        with io.BytesIO(export_memo(MEMO, "docx")) as stream:
            paras = Document(stream).paragraphs
        self.assertEqual([p.style.name for p in paras[:2]], ["Heading 1", "Heading 2"])
        self.assertEqual(paras[2].text, "1. 定金 30%")
        term = next(run for run in paras[2].runs if run.text == "定金")
        self.assertTrue(term.bold)
        self.assertEqual(term._element.rPr.rFonts.get(qn("w:eastAsia")), "Microsoft YaHei")
        self.assertTrue(next(run for run in paras[3].runs if run.text == "首批").italic)
        self.assertEqual(paras[4].style.name, "Quote")
        self.assertEqual(paras[-1].text, '订单号 = "AB-350"\n数量 < 500')
        self.assertEqual(paras[-1].runs[0].font.name, "Consolas")

    def test_pdf_paginated_content_and_chinese_glyphs(self):
        content = MEMO + "\n" + "\n\n".join(f"第{i:03}项报价" for i in range(110)) + "\n\n" + "X" * 600
        with pymupdf.open(stream=export_memo(content, "pdf"), filetype="pdf") as pdf:
            self.assertGreater(len(pdf), 1)
            text = "".join(page.get_text() for page in pdf).replace("\xa0", " ")
            for phrase in ("报价跟进", "定金", "尾款尚待买方确认。", "数量 < 500", "第109项报价"):
                self.assertIn(phrase, text)
            self.assertEqual(text.count("X"), 600)
            self.assertNotIn("�", text)
            for page in pdf:
                for span in page.get_texttrace():
                    for codepoint, glyph_id, _, bbox in span["chars"]:
                        if "\u3400" <= chr(codepoint) <= "\u9fff":
                            self.assertGreater(glyph_id, 0)
                        self.assertGreaterEqual(bbox[0], 0)
                        self.assertLessEqual(bbox[2], page.rect.width)

    def test_empty_pdf_and_concurrent_exports_are_independent(self):
        contents = ["", "甲方独有的条款", "乙方独有的条款"]
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda text: export_memo(text, "pdf"), contents))
        for idx, stream in enumerate(results):
            with pymupdf.open(stream=stream) as pdf:
                self.assertEqual(pdf[0].get_text().strip(), contents[idx])
