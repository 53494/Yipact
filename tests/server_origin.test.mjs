import assert from "node:assert/strict";
import test from "node:test";
import { serveFromBackend } from "../yipact-site/lib/server-origin.js";

test("the hosted UI forwards account cookies, origin, body and upstream cookies to the same server", async t => {
  const backend = "https://backend.example.test";
  const site = "https://workspace.example.test";
  t.mock.method(globalThis, "fetch", async request => {
    assert.equal(request.url, backend + "/api/auth/login");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("Origin"), backend);
    assert.equal(request.headers.get("Cookie"), "yipact_signup=test");
    assert.equal(request.headers.get("X-Forwarded-Host"), null);
    assert.deepEqual(await request.json(), {username: "reader"});
    return new Response("{}", {headers: {"Set-Cookie": "yipact_session=test; HttpOnly; Path=/"}});
  });
  const request = new Request(site + "/api/auth/login", {
    method: "POST", body: JSON.stringify({username: "reader"}),
    headers: {Origin: site, Cookie: "platform_session=other; yipact_signup=test", "X-Forwarded-Host": "elsewhere.example"},
  });
  const response = await serveFromBackend(request, backend);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Set-Cookie"), /yipact_session=test/);
});

test("the hosted UI rejects foreign origins and unsafe backend configuration", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("unexpected request"); });
  const site = "https://workspace.example.test";
  const request = new Request(site + "/api/meetings", {headers: {Origin: "https://other.example"}});
  assert.equal((await serveFromBackend(request, "https://backend.example.test")).status, 403);
  for (const origin of [site, "http://backend.example.test", "https://backend.example.test/path", "bad"]) {
    assert.equal((await serveFromBackend(request, origin)).status, 503);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
