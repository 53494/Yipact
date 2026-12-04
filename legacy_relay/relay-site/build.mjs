import {readFile, writeFile, mkdir, copyFile} from "node:fs/promises";

const read = path => readFile(path, "utf8");
const html = (await read("ui/index.html")).replace(
  '<script src="/static/app.js"',
  '<script src="/static/transport.js" defer></script>\n    <script src="/static/app.js"',
);
if (!html.includes('src="/static/transport.js"')) throw Error("Hosted transport is missing");
const assets = {
  "/": ["text/html; charset=utf-8", html],
  "/static/styles.css": ["text/css; charset=utf-8", await read("ui/styles.css")],
  "/static/app.js": ["text/javascript; charset=utf-8", await read("ui/app.js")],
  "/static/transport.js": ["text/javascript; charset=utf-8", await read("transport.js")],
};
const policy = JSON.parse(await read("policy.json"));
const module = "const ASSETS = " + JSON.stringify(assets) + ";\nconst POLICY = " +
  JSON.stringify(policy) + ";\n" + await read("worker.mjs");
await mkdir("dist/server", {recursive: true});
await mkdir("dist/.openai", {recursive: true});
await writeFile("dist/server/index.js", module);
await copyFile(".openai/hosting.json", "dist/.openai/hosting.json");
