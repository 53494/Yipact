"""In-memory text extraction. Image-only and encrypted PDFs yield an empty index."""
import base64
import csv
import io
import json
import re
import zipfile
import zlib
from bisect import bisect_right
from dataclasses import dataclass
from operator import attrgetter
from pathlib import Path
from xml.etree import ElementTree

from backend.core.errors import ApiError

from backend.core.schemas import DocumentLine
from .word import read_word

MAX_BYTES = 10 * 1024 * 1024
WINDOW = 900
OVERLAP = 120


@dataclass(frozen=True)
class Chunk:
    chunk_id: str
    index: int
    filename: str
    text: str
    start_line: int
    end_line: int
    start_offset: int
    end_offset: int


@dataclass
class ParsedDocument:
    file_type: str
    full_text: str
    lines: list[DocumentLine]
    chunks: list[Chunk]
    csv_rows: list[list[str]] | None
    csv_display_rows: list[list[str]] | None
    preview: dict


def line_number(lines: list[DocumentLine], offset: int) -> int:
    """Return the 1-based line containing a code-point offset in the full text."""
    return bisect_right(lines, offset, key=attrgetter("start_offset"))


def decode_text(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030", errors="replace")


# Read text-showing operators in unfiltered and Flate-compressed PDF streams.
# Fonts requiring a custom character map may have no extractable Unicode text.
PDF_TOKEN = re.compile(rb"\((?:\\[\s\S]|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\[|\]|[^\s()<>\[\]]+")
PDF_ESC = re.compile(rb"\\([0-7]{1,3}|\r\n|[\s\S])")


def pdf_string(token: bytes) -> str:
    if token.startswith(b"<"):
        digits = b"".join(token[1:-1].split())
        raw = bytes.fromhex((digits + b"0" * (len(digits) % 2)).decode("ascii"))
    else:
        escapes = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f",
                   b"\r": b"", b"\n": b"", b"\r\n": b""}

        def unescape(match):
            value = match[1]
            if value[:1] in b"01234567":
                return bytes([int(value, 8) % 256])
            return escapes.get(value, value)

        raw = PDF_ESC.sub(unescape, token[1:-1])
    if raw.startswith((b"\xfe\xff", b"\xff\xfe")):
        return raw.decode("utf-16", errors="replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def pdf_stream_text(data: bytes) -> str:
    lines = []
    remaining = 2 * MAX_BYTES
    for stream in re.finditer(rb"\bstream\r?\n(.*?)\r?\n?endstream\b", data, re.S):
        body = stream[1]
        header = data[max(0, stream.start() - 1000):stream.start()].rsplit(b"endobj", 1)[-1]
        if b"/Subtype" in header and b"/Image" in header:
            continue
        filters = re.search(rb"/Filter\s*(\[[^\]]*\]|/\w+)", header)
        if filters:
            try:
                for name in re.findall(rb"/(\w+)", filters[1]):
                    if name in (b"ASCII85Decode", b"A85"):
                        body = base64.a85decode(body.strip(), adobe=True)
                    elif name in (b"FlateDecode", b"Fl"):
                        body = zlib.decompressobj().decompress(body, remaining)
                    else:
                        body = b""
                        break
            except (ValueError, zlib.error):
                continue
        body = body[:remaining]
        remaining -= len(body)
        for block in re.finditer(rb"\bBT\b(.*?)\bET\b", body, re.S):
            strings = []
            for match in PDF_TOKEN.finditer(block[1]):
                token = match[0]
                if token.startswith((b"(", b"<")):
                    strings.append(pdf_string(token))
                elif token in (b"Tj", b"TJ", b"'", b'"'):
                    lines.append("".join(strings))
                    strings.clear()
                elif token.isalpha():
                    strings.clear()
        if remaining == 0:
            break
    return "\n".join(lines)


def pdf_layout(data: bytes) -> tuple[str, list[dict]]:
    if not data.startswith(b"%PDF"):
        return "", []
    try:
        import pymupdf

        with pymupdf.open(stream=data, filetype="pdf") as pdf:
            if pdf.needs_pass:
                return "", []
            pages, text_lines = [], []
            offset = 0
            for page in pdf:
                width, height = page.rect.width, page.rect.height
                page_start = offset
                spans = []
                # Excluding image bytes keeps scanned PDFs inexpensive to index.
                flags = pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES
                for block in page.get_text("rawdict", flags=flags)["blocks"]:
                    for line in block.get("lines", []):
                        parts = []
                        for span in line["spans"]:
                            chars = span["chars"]
                            text = "".join(c["c"] for c in chars)
                            parts.append(text)
                            # Word boxes preserve proportional fonts and cell positions.
                            for start, end in _word_groups(chars):
                                rect = pymupdf.Rect(chars[start]["bbox"])
                                for char in chars[start + 1:end]:
                                    rect |= pymupdf.Rect(char["bbox"])
                                rect = (rect * page.rotation_matrix) & page.rect
                                size = sum(len(c["c"]) for c in chars[start:end])
                                if not rect.is_empty:
                                    box = [rect.x0 / width, rect.y0 / height, rect.width / width, rect.height / height]
                                    hit = dict(start_offset=offset, end_offset=offset + size,
                                               box=[round(n, 6) for n in box])
                                    if page.rotation == 0 and line["dir"][0] > 0.999:
                                        hit["dir"] = "rtl" if span.get("bidi", 0) % 2 else "ltr"
                                    spans.append(hit)
                                offset += size
                        text_lines.append("".join(parts))
                        offset += 1
                layout = dict(page_no=page.number + 1, width=width, height=height, spans=spans)
                if offset > page_start:
                    layout.update(start_offset=page_start, end_offset=offset - 1)
                pages.append(layout)
            text = "\n".join(text_lines)
            return (text if text.strip() else ""), pages
    except (ImportError, OSError, RuntimeError, ValueError):
        pass
    text = "" if b"/Encrypt" in data else pdf_stream_text(data)
    return (text if text.strip() else ""), []


def _word_groups(chars):
    """Group adjacent whitespace/non-whitespace glyphs without changing their offsets."""
    start = 0
    for index in range(1, len(chars) + 1):
        if index == len(chars) or chars[index]["c"].isspace() != chars[start]["c"].isspace():
            yield start, index
            start = index


def chunk_text(filename: str, text: str, lines: list[DocumentLine]) -> list[Chunk]:
    chunks = []
    start = 0
    while start < len(text):
        end = min(start + WINDOW, len(text))
        if end < len(text):
            boundary = text.rfind("\n", start + WINDOW // 2, end)
            if boundary >= 0:
                end = boundary + 1
        window = text[start:end]
        part = window.strip()
        if part:
            first = end - len(window.lstrip())
            last = first + len(part)
            index = len(chunks)
            chunks.append(Chunk(f"c{index + 1}", index, filename, part,
                                line_number(lines, first), line_number(lines, last - 1),
                                first, last))
        if end == len(text):
            break
        start = end - OVERLAP
    return chunks


def parse_document_content(filename: str, data: bytes) -> ParsedDocument:
    if len(data) > MAX_BYTES:
        raise ApiError(413, "file_size", "每个文件最多 10 MB。")
    ext = Path(filename).suffix.lower()
    csv_rows = None
    csv_display_rows = None
    preview = {"version": 1, "original": True}
    try:
        if ext == ".docx":
            text, preview["blocks"] = read_word(data, 3 * MAX_BYTES)
        elif ext == ".pdf":
            text, preview["pages"] = pdf_layout(data)
        elif ext in (".txt", ".md", ".json", ".csv"):
            text = decode_text(data)
            if ext == ".json":
                text = json.dumps(json.loads(text), ensure_ascii=False, indent=2)
                # Lone surrogates in JSON escape sequences cannot be sent in a UTF-8 response.
                text = text.encode("utf-8", errors="replace").decode("utf-8")
            elif ext == ".csv":
                csv_display_rows = [[cell.replace("\r\n", "\n").replace("\r", "\n") for cell in row]
                                    for row in csv.reader(io.StringIO(text, newline=""))]
                csv_rows = [[cell.replace("\n", " ") for cell in row] for row in csv_display_rows]
                text = "\n".join(" | ".join(row) for row in csv_rows)
        else:
            raise ApiError(415, "file_type", "不支持此文件类型。")
    except (ValueError, KeyError, RuntimeError, OSError, ElementTree.ParseError,
            zipfile.BadZipFile, csv.Error, RecursionError) as exc:
        raise ApiError(422, "file_unreadable", "无法解析文件，请检查文件格式。") from exc

    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = []
    offset = 0
    if text or csv_rows:
        for line_no, line in enumerate(text.split("\n"), 1):
            end = offset + len(line)
            lines.append(DocumentLine(line_no=line_no, text=line, start_offset=offset, end_offset=end))
            offset = end + 1
    return ParsedDocument(ext[1:], text, lines, chunk_text(filename, text, lines), csv_rows, csv_display_rows, preview)


def parse_document(filename: str, data: bytes) -> list[Chunk]:
    """The original chunk-only entry point used by existing callers."""
    return parse_document_content(filename, data).chunks
