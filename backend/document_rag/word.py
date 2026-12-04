"""A structured Word body and its canonical paragraph text, built in the same pass."""
import io
import re
import zipfile
from xml.etree import ElementTree as ET

from backend.core.errors import ApiError

WORD_CONTAINERS = ("sdt", "sdtContent", "customXml", "ins", "moveTo", "smartTag", "dir", "bdo")


def _inline_image(drawing):
    image = {}
    for element in drawing.iter():
        name = element.tag.rsplit("}", 1)[-1]
        if name in ("blip", "imagedata"):
            for key, value in element.attrib.items():
                if key.endswith(("relationships}embed", "relationships}id")):
                    image["relationship"] = value
        elif name == "extent" and "cx" in element.attrib and "cy" in element.attrib:
            # 914400 English Metric Units per inch; CSS uses 96px per inch.
            try:
                width, height = (int(element.get(k)) / 9525 for k in ("cx", "cy"))
                if width > 0 and height > 0:
                    image.update(width=round(width, 2), height=round(height, 2))
            except ValueError:
                pass
        elif name == "docPr":
            alt = element.get("descr") or element.get("title")
            if alt:
                image["alt"] = alt
    return image if image.get("relationship") else None


def _rgb(value):
    return "#" + value if value and re.fullmatch("[0-9a-fA-F]{6}", value) else None


def read_word(data: bytes, xml_limit: int) -> tuple[str, list[dict]]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        xml = archive.getinfo("word/document.xml")
        if xml.file_size > xml_limit:
            raise ApiError(413, "archive_size", "解压后的文件过大。")
        root = ET.fromstring(archive.read(xml))
    ns = root.tag.partition("}")[0] + "}"
    body = root.find(ns + "body")
    if body is None:
        raise ValueError("Missing Word body")
    paragraphs = []
    next_line = 1

    def prop(node, name, default=None):
        value = node.find("/".join(ns + part for part in name.split("/")))
        return value.get(ns + "val", default) if value is not None else default

    def enabled(node, name):
        el = node.find(ns + "rPr/" + ns + name)
        return el is not None and el.get(ns + "val") not in {"0", "false", "off", "none"}

    containers = {ns + name for name in WORD_CONTAINERS}
    run_containers = containers | {ns + "hyperlink", ns + "fldSimple"}

    def children(node, tag, wrappers):
        for element in node:
            if element.tag == ns + tag:
                yield element
            elif element.tag in wrappers:
                yield from children(element, tag, wrappers)

    def paragraph(node):
        nonlocal next_line
        runs = []
        for run in children(node, "r", run_containers):
            run_style = {}
            for name, flag in (("b", "bold"), ("i", "italic"), ("u", "underline")):
                if enabled(run, name):
                    run_style[flag] = True
            if color := _rgb(prop(run, "rPr/color")):
                run_style["color"] = color
            chars = []
            for item in run:
                if item.tag == ns + "t":
                    chars.append(item.text or "")
                elif item.tag in (ns + "br", ns + "cr"):
                    chars.append("\n")
                elif item.tag == ns + "tab":
                    chars.append("\t")
                elif item.tag in (ns + "drawing", ns + "pict"):
                    image = _inline_image(item)
                    if image:
                        if chars:
                            runs.append({"text": "".join(chars), **run_style})
                            chars.clear()
                        runs.append({"text": "", "image": image})
            if chars:
                runs.append({"text": "".join(chars), **run_style})
        text = "".join(run["text"] for run in runs)
        paragraphs.append(text)
        source_style = prop(node, "pPr/pStyle", "").lower().replace(" ", "")
        heading = re.fullmatch(r"(?:heading|标题)([1-6])", source_style)
        if heading:
            style = "heading" + heading[1]
        elif source_style in ("title", "标题"):
            style = "title"
        elif "list" in source_style or node.find(ns + "pPr/" + ns + "numPr") is not None:
            style = "list"
        else:
            style = "normal"
        result = dict(type="paragraph", start_line=next_line, end_line=next_line + text.count("\n"),
                      style=style, runs=runs)
        if style == "list" and ("number" in source_style or "bullet" in source_style):
            result["list_kind"] = "number" if "number" in source_style else "bullet"
        align = prop(node, "pPr/jc")
        if align in ("left", "right", "center", "both", "start", "end"):
            result["align"] = {"both": "justify", "start": "left", "end": "right"}.get(align, align)
        next_line = result["end_line"] + 1
        return result

    def blocks(parent):
        output = []
        for child in parent:
            if child.tag == ns + "p":
                output.append(paragraph(child))
            elif child.tag == ns + "tbl":
                output.append(table(child))
            elif child.tag in containers:
                output.extend(blocks(child))
        return output

    def table(node):
        rows = []
        above = {}
        for row in children(node, "tr", containers):
            cells, continued, col = [], {}, int(prop(row, "trPr/gridBefore", "0"))
            for tc in children(row, "tc", containers):
                width = max(1, min(1000, int(prop(tc, "tcPr/gridSpan", "1"))))
                merge = tc.find(ns + "tcPr/" + ns + "vMerge")
                if merge is not None and merge.get(ns + "val") != "restart" and col in above:
                    cell = above[col]
                    cell["rowspan"] = cell.get("rowspan", 1) + 1
                else:
                    cell = {"blocks": blocks(tc)}
                    shading = tc.find(ns + "tcPr/" + ns + "shd")
                    if shading is not None and (fill := _rgb(shading.get(ns + "fill"))):
                        cell["background"] = fill
                    if width > 1:
                        cell["colspan"] = width
                    cells.append(cell)
                if merge is not None:
                    continued[col] = cell
                col += width
            rows.append({"cells": cells})
            above = continued
        table_layout = {"type": "table", "rows": rows}
        grid = [col.get(ns + "w", "") for col in node.findall(ns + "tblGrid/" + ns + "gridCol")]
        if grid and all(w.isascii() and w.isdigit() and 0 < int(w) <= 100000 for w in grid):
            table_layout["column_widths"] = [int(w) for w in grid]
        return table_layout

    result = blocks(body)
    return "\n".join(paragraphs), result
