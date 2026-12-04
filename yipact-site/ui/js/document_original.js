import { getClientId } from "./state.js";

let originals = new WeakMap();

export async function originalFile(doc, signal) {
  if (originals.has(doc)) return originals.get(doc);
  const url = new URL(doc.preview.original_url, location.origin);
  if (url.origin !== location.origin) throw new Error("Invalid original URL");
  const response = await fetch(url, { headers: { "X-Client-Id": getClientId() }, signal, redirect: "error" });
  if (!response.ok) throw new Error("Original unavailable");
  const blob = await response.blob();
  signal.throwIfAborted();
  // Keep at most one original in memory. The cached document can be collected
  // as soon as its meeting tabs are released.
  originals = new WeakMap([[doc, blob]]);
  return blob;
}
