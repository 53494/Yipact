"""Render the private editor's Markdown to in-memory download formats."""
import io
import os
import re
from dataclasses import dataclass
from html import escape
from pathlib import Path
from threading import Lock
from typing import Literal

import pymupdf
from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from markdown_it import MarkdownIt


@dataclass
class Span:
    text: str
    bold: bool = False
    italic: bool = False
    strike: bool = False
    code: bool = False
    highlight: bool = False


@dataclass
class Block:
    spans: list[Span]
    heading: int = 0
    code: bool = False
    quoted: bool = False
    level: int = 0
    marker: str = ""


def highlight_delimiter(state, silent):
    # markdown-it consumes code spans and escaped characters before we see them.
    if not state.src.startswith("==", state.pos):
        return False
    if not silent:
        state.push("highlight_delimiter", "", 0).content = "=="
    state.pos += 2
    return True


def inline_spans(tokens):
    styles = set()
    spans = []
    link_url = ""
    link_start = 0
    pending = None
    paired = set()
    for i, token in enumerate(tokens):
        if token.type in ("softbreak", "hardbreak"):
            pending = None
        elif token.type == "highlight_delimiter":
            if pending is None:
                pending = i
            else:
                paired.update((pending, i))
                pending = None
    highlighted = False
    for i, token in enumerate(tokens):
        if i in paired:
            highlighted = not highlighted
            continue
        if token.type == "link_open":
            link_url = token.attrGet("href") or ""
            link_start = len(spans)
        elif token.type == "link_close":
            label = "".join(span.text for span in spans[link_start:])
            if link_url and link_url.removeprefix("mailto:") != label:
                spans.append(Span(f" ({link_url})", highlight=highlighted))
        elif token.nesting == 1:
            styles.add(token.tag)
        elif token.nesting == -1:
            styles.discard(token.tag)
        elif token.type in ("softbreak", "hardbreak"):
            spans.append(Span("\n"))
        elif token.content:
            spans.append(Span(token.content, "strong" in styles, "em" in styles,
                              "s" in styles, token.type == "code_inline", highlighted))
    return spans


def parse_blocks(content: str) -> list[Block]:
    # Raw HTML is always text. No user-provided resources are fetched when rendering.
    parser = MarkdownIt("commonmark", {"html": False}).enable("strikethrough")
    parser.inline.ruler.before("emphasis", "memo_highlight", highlight_delimiter)
    blocks = []
    lists = []
    marker = ""
    quote_depth = heading = 0
    for token in parser.parse(content):
        if token.type == "heading_open":
            heading = int(token.tag[1:])
        elif token.type == "heading_close":
            heading = 0
        elif token.type in ("blockquote_open", "blockquote_close"):
            quote_depth += token.nesting
        elif token.type == "ordered_list_open":
            lists.append(token.attrs.get("start", 1))
        elif token.type == "bullet_list_open":
            lists.append(None)
        elif token.type in ("ordered_list_close", "bullet_list_close"):
            lists.pop()
        elif token.type == "list_item_open":
            number = lists[-1]
            marker = "• " if number is None else f"{number}. "
            if number is not None:
                lists[-1] += 1
        elif token.type in ("inline", "fence", "code_block", "hr"):
            code = token.type in ("fence", "code_block")
            if code:
                spans = [Span(token.content.removesuffix("\n"), code=True)]
            elif token.type == "hr":
                spans = [Span("────")]
            else:
                spans = inline_spans(token.children or [])
            blocks.append(Block(spans, heading, code, bool(quote_depth), len(lists), marker))
            marker = ""
    return blocks


def plain_text(blocks):
    paragraphs = []
    for block in blocks:
        indent = "  " * max(0, block.level - 1)
        lines = "".join(span.text for span in block.spans)
        paragraphs.append(indent + block.marker + lines)
    return "\n\n".join(paragraphs).encode("utf-8")


def word_document(blocks):
    doc = Document()
    doc.core_properties.title = "会议备忘录"
    normal = doc.styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(6)
    for block in blocks:
        style = f"Heading {block.heading}" if block.heading else ("Quote" if block.quoted else "Normal")
        paragraph = doc.add_paragraph(style=style)
        if block.level or block.quoted or block.code:
            paragraph.paragraph_format.left_indent = Inches(0.24 * min(8, max(1, block.level)))
        if block.marker:
            paragraph.paragraph_format.first_line_indent = Inches(-0.20)
            paragraph.add_run(block.marker)
        for span in block.spans:
            run = paragraph.add_run(span.text)
            run.font.name = "Consolas" if span.code else "Microsoft YaHei"
            run._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
            run.bold = span.bold or bool(block.heading)
            run.italic = span.italic
            run.font.strike = span.strike
            if span.highlight:
                run.font.highlight_color = WD_COLOR_INDEX.YELLOW
            if span.code:
                run.font.size = Pt(10)
            if block.heading:
                run.font.color.rgb = RGBColor.from_string("1F3539")
    out = io.BytesIO()
    doc.save(out)
    return out.getvalue()


def html_span(span):
    # MuPDF does not wrap long unbroken Latin tokens by default. Supply break
    # opportunities for identifiers and URLs without altering the memo itself.
    text = re.sub(r"[!-~]{25,}", lambda m: "\u200b".join(
        m[0][i:i + 16] for i in range(0, len(m[0]), 16)), span.text)
    html = escape(text)
    if span.code:
        html = html.expandtabs(4).replace("  ", " &nbsp;")
    html = html.replace("\n", "<br/>")
    for active, tag in ((span.bold, "strong"), (span.italic, "em"), (span.strike, "s"), (span.code, "code")):
        if active:
            html = f"<{tag}>{html}</{tag}>"
    return f'<mark class="hl">{html}</mark>' if span.highlight else html


PDF_LOCK = Lock()
PDF_CSS = """
body { margin: 0; font: 11pt sans-serif; color: #213237; line-height: 1.5; }
h1, h2, h3, h4, h5, h6 { margin: 12pt 0 5pt; color: #183d40; }
h1 { font-size: 22pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
p { margin: 0 0 6pt; }
.quote { border-left: 2pt solid #568282; padding: 3pt 7pt; color: #425b5e; }
.code { background-color: #f0f3f2; padding: 5pt 7pt; }
code { font-size: 10pt; }
mark.hl { background-color: #fef08a; color: #1f2937; }
"""


def pdf_document(blocks):
    paragraphs = []
    for block in blocks:
        tag = f"h{block.heading}" if block.heading else "p"
        classes = "quote" if block.quoted else ("code" if block.code else "")
        indent = min(8, block.level) * 12
        html = block.marker + "".join(html_span(span) for span in block.spans)
        paragraphs.append(f'<{tag} class="{classes}" style="margin-left:{indent}pt">{html}</{tag}>')

    # Story, font discovery and subsetting use shared native MuPDF state.
    with PDF_LOCK:
        font_dir = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
        css = PDF_CSS
        archive = None
        for regular, bold in (("msyh.ttc", "msyhbd.ttc"), ("Deng.ttf", "Dengb.ttf")):
            if (font_dir / regular).is_file() and (font_dir / bold).is_file():
                archive = pymupdf.Archive(str(font_dir))
                css += f"""
                @font-face {{ font-family: Memo; src: url({regular}); }}
                @font-face {{ font-family: Memo; src: url({bold}); font-weight: bold; }}
                body, code {{ font-family: Memo, sans-serif; }}
                """
                break
        story = pymupdf.Story("".join(paragraphs) or "<p></p>", user_css=css, archive=archive)
        out = io.BytesIO()
        writer = pymupdf.DocumentWriter(out)
        paper = pymupdf.paper_rect("a4")
        frame = paper + (48, 44, -48, -44)
        story.write(writer, lambda *_: (paper, frame, None))
        writer.close()
        with pymupdf.open(stream=out.getvalue(), filetype="pdf") as pdf:
            pdf.set_metadata({"title": "会议备忘录", "creator": "译拍即合 Yipact"})
            pdf.subset_fonts()
            return pdf.tobytes(garbage=3, deflate=True)


def export_memo(content: str, format: Literal["txt", "docx", "pdf"]) -> bytes:
    # XML 1.0 cannot represent some control characters accepted in JSON strings.
    content = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "�", content)
    blocks = parse_blocks(content)
    if format == "txt":
        return plain_text(blocks)
    if format == "docx":
        return word_document(blocks)
    if format == "pdf":
        return pdf_document(blocks)
    raise ValueError("不支持此导出格式。")
