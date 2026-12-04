import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

// The deployable Sites checkout also works on its own. When built from the
// full project, refresh its UI and language policy from the shared sources.
const inWorkspace = await stat("../frontend/index.html").then(s => s.isFile(), () => false);
if (inWorkspace) {
  await cp("../frontend", "ui", { recursive: true });
  await cp("../shared/reader-languages.json", "lib/reader-languages.json");
}
const ui = inWorkspace ? "../frontend" : "ui";
const textTypes = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".html": "text/html", ".json": "application/json", ".txt": "text/plain",
};
const binaryTypes = { ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm" };
const assets = {};
for (const entry of await readdir(ui, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const disk = path.join(entry.parentPath, entry.name);
  const url = "/" + path.relative(ui, disk).split(path.sep).join("/");
  const extension = path.extname(disk).toLowerCase();
  const type = textTypes[extension];
  if (!type) {
    const binary = await readFile(disk);
    assets[url] = [binaryTypes[extension] || "application/octet-stream", binary.toString("base64"), "base64"];
    continue;
  }
  let source = await readFile(disk, "utf8");
  if (url === "/js/api.js") {
    const start = source.indexOf("export class SessionSocket");
    if (start < 0) throw Error("Missing frontend session transport");
    source = source.slice(0, start) + await readFile("session-sync.js", "utf8");
  }
  assets[url] = [type + "; charset=utf-8", source];
}
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await build({
  entryPoints: ["worker.js"], outfile: "dist/server/index.js",
  bundle: true, format: "esm", target: "es2022", define: { STATIC_ASSETS: JSON.stringify(assets) },
});
await cp(".openai/hosting.json", "dist/.openai/hosting.json");
await cp("drizzle", "dist/.openai/drizzle", { recursive: true });
