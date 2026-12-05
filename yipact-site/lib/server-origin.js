// Use the same FastAPI server for the application, its cookies and its live sockets.
export async function serveFromBackend(request, configuredOrigin) {
  const unavailable = () => Response.json(
    {detail: "无法连接译拍即合服务器，请稍后重试。"},
    {status: 503, headers: {"Cache-Control": "no-store"}},
  );
  const incoming = new URL(request.url);
  const appPage = ["/", "/app", "/app/", "/index.html", "/showcase.html"].includes(incoming.pathname);
  if (!appPage && !/^\/(api|js|styles|ws\/sessions)\//.test(incoming.pathname)) {
    return new Response("Not found", {status: 404});
  }
  let target;
  try {
    target = new URL(configuredOrigin);
    if (target.protocol !== "https:" || target.username || target.password || target.pathname !== "/"
        || target.search || target.hash || target.origin === incoming.origin) return unavailable();
  } catch {
    return unavailable();
  }
  const headers = new Headers(request.headers);
  const cookies = (headers.get("Cookie") || "").split(";").map(part => part.trim())
    .filter(part => /^(yipact_session|yipact_signup)=/.test(part));
  headers.delete("Cookie");
  if (cookies.length) headers.set("Cookie", cookies.join("; "));
  headers.delete("Authorization");
  if (headers.has("Origin")) {
    if (headers.get("Origin") !== incoming.origin) {
      return Response.json({detail: "请求来源无效。"}, {status: 403});
    }
    headers.set("Origin", target.origin);
  }
  for (const name of ["Host", "Forwarded", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Forwarded-For"]) {
    headers.delete(name);
  }
  // The runtime supplies this header on public traffic. Do not trust a caller's X-Forwarded-For.
  const remote = request.headers.get("CF-Connecting-IP");
  if (remote) headers.set("X-Forwarded-For", remote);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  try {
    const upstream = new Request(target, request);
    return await fetch(new Request(upstream, {headers, redirect: "manual"}));
  } catch {
    return unavailable();
  }
}
