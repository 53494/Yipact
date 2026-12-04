import { Unzip, UnzipInflate } from "fflate";
import { SaxesParser } from "saxes";
import { check } from "./common.js";

const containers = new Set(["sdt", "sdtContent", "customXml", "ins", "moveTo", "smartTag", "dir", "bdo"]);
const runContainers = new Set([...containers, "hyperlink", "fldSimple"]);
// Retain only the Word body elements needed by the index and preview. No external
// relationships, HTML, or executable markup are forwarded to the browser.
function wordBody(bytes) {
  const parser = new SaxesParser({xmlns: true});
  const keep = new Set([...runContainers,
    ..."body p pPr pStyle numPr jc r rPr b i u color t tab br cr drawing pict tbl tblGrid gridCol tr trPr gridBefore tc tcPr gridSpan vMerge shd".split(" ")]);
  const stack = [];
  let body, namespace;
  parser.on("opentag", tag => {
    if (tag.local === "document" && !stack.length) namespace = tag.uri;
    const parent = stack.at(-1);
    if (parent?.image) {
      const attrs = Object.values(tag.attributes);
      if (["blip", "imagedata"].includes(tag.local)) {
        const rel = attrs.find(a => a.uri.endsWith("/relationships") && ["embed", "id"].includes(a.local));
        if (rel) parent.image.relationship = rel.value;
      } else if (tag.local === "extent") {
        const width = Number(tag.attributes.cx?.value) / 9525, height = Number(tag.attributes.cy?.value) / 9525;
        if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
          parent.image.width = Math.round(width * 100) / 100;
          parent.image.height = Math.round(height * 100) / 100;
        }
      } else if (tag.local === "docPr") {
        const alt = tag.attributes.descr?.value || tag.attributes.title?.value;
        if (alt) parent.image.alt = alt;
      }
      stack.push(parent);
      return;
    }
    let node = null;
    if (tag.uri === namespace && keep.has(tag.local) && (parent || tag.local === "body")) {
      node = {name: tag.local, children: []};
      node.val = Object.values(tag.attributes).find(a => a.uri === namespace && a.local === "val")?.value;
      if (["drawing", "pict"].includes(tag.local)) node.image = {};
      if (tag.local === "shd") node.fill = Object.values(tag.attributes).find(a => a.uri === namespace && a.local === "fill")?.value;
      if (tag.local === "gridCol") node.width = Number(Object.values(tag.attributes).find(a => a.uri === namespace && a.local === "w")?.value);
      if (parent) parent.children.push(node);
      if (tag.local === "body") body = node;
    }
    stack.push(node);
  });
  const append = text => {
    const node = stack.at(-1);
    if (node?.name === "t") node.text = (node.text || "") + text;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => stack.pop());
  let size = 0;
  const zip = new Unzip(entry => {
    if (entry.name !== "word/document.xml") return;
    const decoder = new TextDecoder();
    entry.ondata = (err, chunk, final) => {
      if (err) throw err;
      size += chunk.length;
      check(size <= 30 * 1024 * 1024, 413, "解压后的文件过大。","archive_size");
      parser.write(decoder.decode(chunk, {stream: !final}));
      if (final) parser.close();
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 8192) zip.push(bytes.subarray(i, i + 8192), i + 8192 >= bytes.length);
  check(body, 422, "无法读取 Word 正文。","file_unreadable");
  return body;
}

const child = (node, name) => node?.children.find(c => c.name === name);
const rgb = value => /^[\da-f]{6}$/i.test(value || "") ? "#" + value : null;
function *children(node, name, wrappers = containers) {
  for (const c of node.children) {
    if (c.name === name) yield c;
    else if (wrappers.has(c.name)) yield* children(c, name, wrappers);
  }
}

export function wordLayout(bytes) {
  const body = wordBody(bytes), paragraphs = [];
  let nextLine = 1;
  function paragraph(node) {
    const items = [];
    for (const run of children(node, "r", runContainers)) {
      const style = {}, format = child(run, "rPr");
      for (const [tag, flag] of [["b","bold"], ["i","italic"], ["u","underline"]]) {
        const value = child(format, tag);
        if (value && !["0", "false", "off", "none"].includes(value.val)) style[flag] = true;
      }
      const color = rgb(child(format, "color")?.val);
      if (color) style.color = color;
      let text = "";
      for (const c of run.children) {
        if (c.name === "t") text += c.text || "";
        else if (c.name === "tab") text += "\t";
        else if (c.name === "br" || c.name === "cr") text += "\n";
        else if (c.image?.relationship) {
          if (text) items.push({text, ...style});
          text = "";
          items.push({text:"", image: c.image});
        }
      }
      if (text) items.push({text, ...style});
    }
    const text = items.map(x => x.text).join("");
    paragraphs.push(text);
    const props = child(node, "pPr"), id = (child(props, "pStyle")?.val || "").toLowerCase().replaceAll(" ", "");
    const heading = id.match(/^(?:heading|标题)([1-6])$/);
    const style = heading ? "heading" + heading[1] : ["title", "标题"].includes(id) ? "title" :
      (id.includes("list") || child(props, "numPr")) ? "list" : "normal";
    const block = {type: "paragraph", start_line: nextLine, end_line: nextLine + text.split("\n").length - 1, style, runs: items};
    if (style === "list" && /number|bullet/.test(id)) block.list_kind = id.includes("number") ? "number" : "bullet";
    const align = child(props, "jc")?.val;
    if (["left","right","center","both","start","end"].includes(align)) block.align = ({both:"justify", start:"left", end:"right"})[align] || align;
    nextLine = block.end_line + 1;
    return block;
  }
  function table(node) {
    let above = new Map();
    const rows = Array.from(children(node, "tr"), row => {
      const cells = [], continued = new Map();
      let column = Number(child(child(row, "trPr"), "gridBefore")?.val) || 0;
      for (const tc of children(row, "tc")) {
        const props = child(tc, "tcPr"), merge = child(props, "vMerge");
        const width = Math.min(1000, Math.max(1, Number(child(props, "gridSpan")?.val) || 1));
        let cell = above.get(column);
        if (merge && merge.val !== "restart" && cell) cell.rowspan = (cell.rowspan || 1) + 1;
        else {
          cell = {blocks: blocks(tc)};
          const fill = rgb(child(props, "shd")?.fill);
          if (fill) cell.background = fill;
          if (width > 1) cell.colspan = width;
          cells.push(cell);
        }
        if (merge) continued.set(column, cell);
        column += width;
      }
      above = continued;
      return {cells};
    });
    const grid = child(node, "tblGrid")?.children.filter(c => c.name === "gridCol").map(c => c.width);
    const hasWidths = grid?.length && grid.every(w => Number.isInteger(w) && w > 0 && w <= 100000);
    return {type: "table", rows, ...(hasWidths ? {column_widths: grid} : {})};
  }
  function blocks(node) {
    const result = [];
    for (const c of node.children) {
      if (c.name === "p") result.push(paragraph(c));
      else if (c.name === "tbl") result.push(table(c));
      else if (containers.has(c.name)) result.push(...blocks(c));
    }
    return result;
  }
  const layout = blocks(body);
  return {text: paragraphs.join("\n"), blocks: layout};
}
