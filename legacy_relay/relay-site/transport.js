"use strict";

// Hosted sessions live in one tab. The worker only receives stateless inference requests.
(() => {
  const languages = Object.freeze({
    zh: "简体中文", "zh-Hant": "繁體中文", yue: "粤语", en: "英语", ja: "日语",
    ko: "韩语", ar: "阿拉伯语", fr: "法语", de: "德语", es: "西班牙语",
  });
  const defaultPair = { A: "zh", B: "en" };
  let active = null;

  function close() {
    if (!active) return;
    active.controller.abort();
    active.rooms.clear();
    active.provider = null;
    active = null;
  }

  function assertActive(session) {
    if (!session || session !== active || session.controller.signal.aborted)
      throw Error("页面连接已关闭，请重新打开页面。");
  }

  async function worker(session, path, payload) {
    assertActive(session);
    const options = {
      cache: "no-store",
      signal: session.controller.signal,
      redirect: "error",
    };
    if (payload) {
      if (session.provider) payload.provider = session.provider;
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(payload);
    }
    let response;
    try {
      response = await fetch("/api/" + path, options);
    } catch {
      assertActive(session);
      throw Error("无法连接翻译服务，请检查网络后重试。");
    }
    const data = await response.json().catch(() => null);
    assertActive(session);
    if (!response.ok || !data)
      throw Error(typeof data?.detail === "string" ? data.detail : "翻译服务暂时不可用，请稍后重试。");
    return data;
  }

  async function open() {
    close();
    const session = {
      token: crypto.randomUUID(), controller: new AbortController(),
      rooms: new Map(), provider: null, defaults: null,
    };
    active = session;
    try {
      const result = await worker(session, "defaults");
      session.defaults = {
        base_url: result.base_url, model: result.model,
        has_key: Boolean(result.has_key), configured: Boolean(result.configured),
      };
      const room = newRoom(session, defaultPair);
      return { token: session.token, room: documentFor(room), config: { ...session.defaults }, languages };
    } catch (error) {
      if (active === session) close();
      throw error;
    }
  }

  function configure(session, options) {
    const model = options.model?.trim();
    if (!model) throw Error("请填写模型名称。");
    let url;
    try { url = new URL(options.base_url); }
    catch { throw Error("请输入有效的模型接口地址。"); }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      throw Error("托管版需要有效的 HTTPS 模型接口地址。");

    const base = url.href.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
    const previous = session.provider;
    const key = options.api_key ?? (previous?.base_url === base ? previous.api_key : "");
    if (base === session.defaults.base_url?.replace(/\/+$/, "") && model === session.defaults.model && !key) {
      session.provider = null;
      return { ...session.defaults };
    }
    session.provider = { base_url: base, model, ...(key ? { api_key: key } : {}) };
    return { base_url: base, model, has_key: Boolean(key), configured: true };
  }

  function languagePair(pair) {
    if (!pair || !Object.hasOwn(languages, pair.A) || !Object.hasOwn(languages, pair.B) || pair.A === pair.B)
      throw Error("请选择两种不同的支持语言。");
    return { A: pair.A, B: pair.B };
  }

  function newRoom(session, pair) {
    const room = {
      id: crypto.randomUUID(), title: "新会话", languages: languagePair(pair),
      messages: [], completed: new Map(), sides: new Map(), tail: Promise.resolve(),
    };
    session.rooms.set(room.id, room);
    return room;
  }

  function summary(room) {
    return {
      id: room.id, title: room.title, languages: { ...room.languages },
      message_count: room.messages.length,
    };
  }

  function documentFor(room) {
    return { ...summary(room), messages: structuredClone(room.messages) };
  }

  function historyFor(room) {
    return room.messages.map(({ speaker, source_lang, target_lang, original, translation }) =>
      ({ speaker, source_lang, target_lang, original, translation }));
  }

  function append(room, speaker, original, segments, requestId) {
    const translation = segments.map(part => part.text).join("");
    const target = speaker === "A" ? "B" : "A";
    room.messages.push({
      id: crypto.randomUUID(), ...(requestId ? { request_id: requestId } : {}),
      speaker, original, segments, translation,
      source_lang: room.languages[speaker], target_lang: room.languages[target],
      created_at: new Date().toISOString(),
    });
    if (room.messages.length === 1) {
      const firstLine = Array.from(original.split(/\r?\n/, 1)[0]);
      room.title = firstLine.slice(0, 24).join("") + (firstLine.length > 24 ? "…" : "");
    }
  }

  function example(session) {
    const room = newRoom(session, defaultPair);
    append(room, "A", "我们希望周五前拿到报价。这个时间，你们看方便吗？", [
      { text: "We’re hoping to get the quote by Friday. ", note: null },
      { text: "Would that work for you?", note: "A polite check on the timing. The speaker is asking whether Friday is feasible, leaving room to suggest another date." },
    ]);
    append(room, "B", "Friday might be a stretch. Could we get it to you on Monday instead?", [
      { text: "周五", note: null },
      { text: "可能有点赶", note: "这里的 a stretch 委婉地表达按期完成有难度。对方接着提出周一，说明他们希望协商日期。" },
      { text: "。我们改到周一把报价发给你们，可以吗？", note: null },
    ]);
    append(room, "A", "可以，周一下午之前发过来就好。", [
      { text: "That works. Please send ", note: null },
      { text: "the quote", note: "The Chinese reply leaves the object unstated. Both speakers have been discussing the quote." },
      { text: " before Monday afternoon.", note: null },
    ]);
    room.title = "示例 · 商务报价";
    return documentFor(room);
  }

  // One timeline per room or side chat, even if both speakers submit together.
  function enqueue(session, owner, operation) {
    const result = owner.tail.then(() => {
      assertActive(session);
      return operation();
    });
    owner.tail = result.catch(() => {});
    return result;
  }

  function textInput(input) {
    if (typeof input !== "string" || !input.trim()) throw Error("请输入文字。");
    if (Array.from(input).length > 16000) throw Error("单条内容最多支持 16000 个字符。");
    return input.trim();
  }

  async function send(session, room, options) {
    const speaker = options.speaker;
    const original = textInput(options.text);
    const requestId = options.request_id;
    if (!["A", "B"].includes(speaker) || !requestId) throw Error("发言参数不完整。");
    const completed = room.completed.get(requestId);
    if (completed) {
      if (completed.original !== original || completed.speaker !== speaker)
        throw Error("该请求编号已用于另一条消息。");
      return documentFor(room);
    }
    const target = speaker === "A" ? "B" : "A";
    const result = await worker(session, "translate", {
      history: historyFor(room),
      current: {
        speaker, original, source_language: languages[room.languages[speaker]],
        target_language: languages[room.languages[target]],
      },
    });
    const segments = result.segments;
    if (!Array.isArray(segments) || !segments.every(s => typeof s?.text === "string" && s.text.length && (s.note == null || typeof s.note === "string"))
        || !segments.some(s => s.text.trim()))
      throw Error("模型返回的译文格式不完整，请重试。");
    append(room, speaker, original, segments, requestId);
    room.completed.set(requestId, { speaker, original });
    return documentFor(room);
  }

  async function explain(session, context, turns) {
    const { reply } = await worker(session, "explain", { context, turns });
    if (typeof reply !== "string" || !reply.trim()) throw Error("模型未返回可显示的解释，请重试。");
    return reply.trim();
  }

  async function openSide(session, room, options) {
    const { message_id, view, viewer, selection, selection_start: start = null } = options;
    const message = room.messages.find(item => item.id === message_id);
    if (!message) throw Error("找不到选区所属的消息。");
    if (!["original", "translation"].includes(view) || !["A", "B"].includes(viewer)
        || typeof selection !== "string" || !selection.trim() || !message[view].includes(selection))
      throw Error("请在一条消息中选择需要解释的文字。");
    if (start !== null && (!Number.isInteger(start) || start < 0 ||
        !Array.from(message[view]).slice(start).join("").startsWith(selection)))
      throw Error("选区位置与当前消息不一致，请重新选取。");
    const context = {
      reader_language: languages[room.languages[viewer]],
      history: historyFor(room), selected_message: message,
      selected_view: view, selection, selection_start_codepoint: start,
    };
    const reply = await explain(session, context, []);
    const id = crypto.randomUUID();
    room.sides.set(id, { context, turns: [{ role: "assistant", content: reply }], tail: Promise.resolve() });
    return { id, reply };
  }

  async function api(path, method = "GET", options = {}) {
    const session = active;
    assertActive(session);
    if (path === "/config" && method === "PUT") return configure(session, options);
    if (path === "/rooms") {
      if (method === "GET") return { rooms: Array.from(session.rooms.values(), summary).reverse() };
      if (method === "POST") return documentFor(newRoom(session, options.languages ?? defaultPair));
    }
    if (path === "/rooms/example" && method === "POST") return example(session);
    const parts = path.split("/");
    const [, collection, roomId, action, sideId] = parts;
    const room = session.rooms.get(roomId);
    if (collection !== "rooms" || !room) throw Error("当前页面中找不到该会话。");
    if (parts.length === 3 && method === "GET") return documentFor(room);
    if (parts.length === 3 && method === "PATCH") return enqueue(session, room, () => {
      room.languages = languagePair(options.languages);
      return documentFor(room);
    });
    if (action === "messages" && parts.length === 4 && method === "POST")
      return enqueue(session, room, () => send(session, room, options));
    if (action === "side" && parts.length === 4 && method === "POST") return openSide(session, room, options);
    if (action === "side" && parts.length === 5) {
      if (method === "DELETE") {
        room.sides.delete(sideId);
        return { closed: true };
      }
      const side = room.sides.get(sideId);
      if (!side) throw Error("这段追问已结束。");
      if (method === "POST") return enqueue(session, side, async () => {
        if (!room.sides.has(sideId)) throw Error("这段追问已结束。");
        const question = { role: "user", content: textInput(options.text) };
        const reply = await explain(session, side.context, [...side.turns, question]);
        if (!room.sides.has(sideId)) throw Error("这段追问已结束。");
        side.turns.push(question, { role: "assistant", content: reply });
        return { id: sideId, reply };
      });
    }
    throw Error("无法识别当前操作。");
  }

  window.relayHosted = Object.freeze({ open, api, close });
  window.addEventListener("pagehide", close);
})();
