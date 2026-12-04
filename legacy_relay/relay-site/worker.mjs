// ASSETS and POLICY are inserted by build.mjs from the checked-in UI and prompts.
const defaultBase = "https://api.deepseek.com";
const defaultModel = "deepseek-flash";

class ClientError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function check(condition, message) {
  if (!condition) throw new ClientError(422, message);
}

function json(body, status = 200) {
  return Response.json(body, {status, headers: {"Cache-Control": "no-store"}});
}

function providerFor(custom, env) {
  if (custom == null) {
    if (!env.DEEPSEEK_API_KEY) throw new ClientError(503, "站点尚未配置默认模型。");
    return {base: defaultBase, model: defaultModel, key: env.DEEPSEEK_API_KEY};
  }
  const url = URL.canParse(custom.base_url) && new URL(custom.base_url);
  check(url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash,
    "远程模型接口需要使用 HTTPS 地址。");
  check(typeof custom.model === "string" && custom.model.trim(), "请填写模型名称。");
  return {base: url.href.replace(/\/+$/, ""), model: custom.model, key: custom.api_key};
}

async function complete(provider, messages, useTools) {
  const payload = {model: provider.model, messages, stream: false};
  if (useTools) payload.tools = [POLICY.tool];
  if (provider.base === defaultBase && provider.model === defaultModel) {
    payload.thinking = {type: "disabled"};
  }
  const headers = {"Content-Type": "application/json"};
  if (provider.key) headers.Authorization = "Bearer " + provider.key;
  let response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    response = await fetch(provider.base + "/chat/completions", {
      method: "POST", headers, body: JSON.stringify(payload),
      redirect: "manual", signal: controller.signal,
    });
  } catch (error) {
    if (provider.base === defaultBase) console.error("DeepSeek fetch:", error.name, String(error.message).slice(0, 240));
    if (error.name === "TimeoutError" || error.name === "AbortError")
      throw new ClientError(504, "模型响应超时，可以从原文气泡重试。");
    throw new ClientError(502, "远程服务无法连接模型，请稍后重试。");
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const hints = {401: "请检查密钥。", 402: "请检查服务商余额。", 429: "请求受限，请稍后重试。"};
    throw new ClientError(502, "模型服务返回 HTTP " + response.status + "。" + (hints[response.status] || "请检查模型服务状态。"));
  }
  const data = await response.json().catch(() => ({}));
  const choice = data.choices?.[0];
  if (!choice?.message || choice.finish_reason === "length")
    throw new ClientError(502, "模型返回的内容不完整，请重试。");
  return choice.message;
}

function userData(value) {
  return {role: "user", content: JSON.stringify(value)};
}

async function translate(data, provider) {
  check(Array.isArray(data.history) && typeof data.current?.original === "string" &&
    data.current.original.trim() && typeof data.current.target_language === "string", "发言参数不完整。");
  const messages = [
    {role: "system", content: POLICY.interpreter},
    userData({history: data.history, current: data.current}),
  ];
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await complete(provider, messages, true);
    const calls = response.tool_calls;
    if (calls?.length === 1 && calls[0]?.function?.name === POLICY.tool.function.name) {
      let args;
      try { args = JSON.parse(calls[0].function.arguments); } catch { /* Request a corrected tool call. */ }
      const parts = args?.segments;
      if (Array.isArray(parts) && parts.every(s => typeof s?.text === "string" && s.text.length &&
          (s.note == null || typeof s.note === "string")) && parts.some(s => s.text.trim())) {
        return {segments: parts.map(({text, note}) => ({text, note: note?.trim() || null}))};
      }
    }
    messages.push(userData({feedback: "请通过一次 submit_translation 工具调用返回有效的 segments 数组。"}));
  }
  throw new ClientError(502, "模型没有提交有效的译文，请重试。");
}

async function explain(data, provider) {
  check(typeof data.context?.selection === "string" && data.context.selection.trim() &&
    Array.isArray(data.context.history) && Array.isArray(data.turns) &&
    data.turns.every(t => ["user", "assistant"].includes(t?.role) && typeof t.content === "string"),
    "请重新选择需要解释的文字。");
  const messages = [
    {role: "system", content: POLICY.side},
    userData({...data.context, task: "解释选中内容在本次对话中的意思。"}),
    ...data.turns.map(({role, content}) => ({role, content})),
  ];
  const result = await complete(provider, messages, false);
  if (typeof result.content !== "string" || !result.content.trim())
    throw new ClientError(502, "模型未返回可显示的解释，请重试。");
  return {reply: result.content.trim()};
}

export default {
  async fetch(request, env) {
    const {pathname, origin} = new URL(request.url);
    if (request.method === "GET" && Object.hasOwn(ASSETS, pathname)) {
      const [type, content] = ASSETS[pathname];
      return new Response(content, {headers: {"Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"}});
    }
    if (request.method === "GET" && pathname === "/api/defaults") {
      return json({base_url: defaultBase, model: defaultModel, has_key: !!env.DEEPSEEK_API_KEY, configured: !!env.DEEPSEEK_API_KEY});
    }
    if (request.method !== "POST" || !["/api/translate", "/api/explain"].includes(pathname))
      return json({detail: "找不到该接口。"}, 404);
    if (request.headers.has("Origin") && request.headers.get("Origin") !== origin)
      return json({detail: "请在站点内发起请求。"}, 403);
    if (!request.headers.get("Content-Type")?.startsWith("application/json"))
      return json({detail: "请求需要使用 JSON。"}, 415);
    try {
      const raw = await request.text();
      if (raw.length > 1000000) throw new ClientError(413, "当前会话过长，请新建会话。");
      let data;
      try { data = JSON.parse(raw); } catch { throw new ClientError(400, "JSON 格式有误。"); }
      check(data && typeof data === "object", "缺少请求内容。");
      const provider = providerFor(data.provider, env);
      return json(pathname === "/api/translate" ? await translate(data, provider) : await explain(data, provider));
    } catch (error) {
      return json({detail: error instanceof ClientError ? error.message : "服务暂时不可用，请重试。"}, error.status || 500);
    }
  },
};
