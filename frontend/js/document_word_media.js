import { unzipSync } from "./vendor/fflate-unzip.min.js";
import { originalFile } from "./document_original.js";

function part(bytes, name, limit) {
  let selected = false;
  return unzipSync(bytes, { filter(file) {
    if (selected || file.name !== name || file.originalSize <= 0 || file.originalSize > limit) return false;
    selected = true;
    return true;
  } })[name];
}

function imageType(bytes) {
  if (!bytes) return null;
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (/^GIF8[79]a/.test(header)) return "image/gif";
  if (header.startsWith("RIFF") && header.slice(8) === "WEBP") return "image/webp";
  return null;
}

export async function wordImages(doc, signal) {
  const original = await originalFile(doc, signal);
  const bytes = new Uint8Array(await original.arrayBuffer());
  signal.throwIfAborted();
  const relationships = part(bytes, "word/_rels/document.xml.rels", 1_048_576);
  if (!relationships) throw new Error("Missing document relationships");
  const xml = new TextDecoder().decode(relationships);
  if (/<!DOCTYPE/i.test(xml)) throw new Error("Unsupported relationship document");
  const tree = new DOMParser().parseFromString(xml, "application/xml");
  const paths = new Map(), urls = new Map();
  const base = "https://package.invalid/word/document.xml";
  for (const rel of tree.getElementsByTagNameNS("*", "Relationship")) {
    if (!rel.getAttribute("Type")?.endsWith("/image") || rel.getAttribute("TargetMode")?.toLowerCase() === "external") continue;
    const target = rel.getAttribute("Target") ?? "";
    if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)|[\\#?]/i.test(target)) continue;
    try {
      const url = new URL(target, base);
      if (url.origin === "https://package.invalid") paths.set(rel.getAttribute("Id"), decodeURIComponent(url.pathname.slice(1)));
    } catch { /* An invalid relationship does not prevent other images opening. */ }
  }
  signal.addEventListener("abort", () => {
    for (const url of urls.values()) if (url) URL.revokeObjectURL(url);
    urls.clear();
  }, { once: true });
  return id => {
    signal.throwIfAborted();
    const path = paths.get(id);
    if (!path) return null;
    if (!urls.has(path)) {
      const image = part(bytes, path, 16 * 1024 * 1024);
      const type = imageType(image);
      urls.set(path, type ? URL.createObjectURL(new Blob([image], { type })) : null);
    }
    return urls.get(path);
  };
}
