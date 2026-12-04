"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
// A single local stroke-icon set keeps the workstation usable offline.
const paths = {
  plus: "M12 5v14 M5 12h14",
  messages:
    "M4 4h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H8l-5 4V6a2 2 0 0 1 1-2 M19 8h1a1 1 0 0 1 1 1v12l-4-3h-5",
  language:
    "M3 6h12 M9 3v3 M5 9a16 16 0 0 0 8 8 M13 6a19 19 0 0 1-9 13 M14 21l4-11 4 11 M16 17h4",
  sliders: "M4 7h5m5 0h6M4 17h9m5 0h2 M10 4v6h4V4z M13 14v6h4v-6z",
  layout: "M3 5h18v14H3z M9 5v14",
  book: "M3 4h5c2 0 3 .5 4 2 1-1.5 2-2 4-2h5v14h-5c-2 0-3 .6-4 2-1-1.4-2-2-4-2H3z M12 6v13",
  x: "M6 6l12 12 M18 6 6 18",
  down: "m7 10 5 5 5-5",
  globe:
    "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2c-5 5-5 15 0 20 5-5 5-15 0-20",
  cursor: "m5 3 13 9-6 1-3 6z",
  send: "m21 3-7 18-4-7-7-4z M10 14 21 3",
  sparkles:
    "m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [attr, value] of Object.entries({
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.75",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(attr, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
document
  .querySelectorAll("[data-icon]")
  .forEach((node) => node.append(icon(node.dataset.icon)));

const people = ["A", "B"];
const state = {
  token: null,
  room: null,
  config: {},
  langs: { zh: "中文", en: "英语" },
  connected: false,
};
const panels = {},
  pending = new Map(),
  drafts = new Map(),
  confirmations = new Map(),
  outbox = new Map();
let ws,
  timer,
  selectionTarget,
  side,
  reconnectTimer,
  pageActive = true,
  navigation = 0;
const other = (person) => (person === "A" ? "B" : "A");
const language = (code) => state.langs[code] || code;
function glyph(code) {
  return (
    {
      zh: "文",
      "zh-Hant": "字",
      en: "Aa",
      ja: "あ",
      ko: "한",
      fr: "É",
      es: "Ñ",
      ar: "ع",
      de: "Ä",
      pt: "Ã",
      ru: "Я",
      yue: "粵",
      it: "It",
    }[code] || (code || "A").slice(0, 2)
  );
}
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    $("toast").hidden = true;
  }, 4800);
}
async function api(path, method = "GET", data) {
  if (!state.token) throw Error("临时连接尚未就绪，请稍后重试。");
  const token = state.token;
  if (window.relayHosted) {
    const result = await window.relayHosted.api(path, method, data);
    if (state.token !== token || !pageActive) throw Error("本页会话已结束。");
    return result;
  }
  const headers = { Authorization: "Bearer " + token };
  if (data !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch("/api" + path, {
    method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const body =
    response.status === 204 ? {} : await response.json().catch(() => null);
  if (state.token !== token) throw Error("临时连接已更新，请在新会话重试。");
  if (body === null) throw Error("未收到有效的服务响应，请稍后重试。");
  if (!response.ok)
    throw Error(
      typeof body.detail === "string"
        ? body.detail
        : "请求未完成，请检查输入后重试。",
    );
  return body;
}
function updateStatus(label, cls) {
  $("connection").className = "status " + cls;
  $("connection").lastElementChild.textContent = label;
}
function initialize(initial) {
  if (!initial.token || !initial.room) throw Error("会话初始化失败。");
  Object.assign(state, {
    token: initial.token,
    room: initial.room,
    langs: initial.languages,
    config: initial.config,
    connected: true,
  });
  updateStatus("本页会话已连接", "live");
  setRoom(initial.room);
}
async function connect() {
  if (!pageActive) return;
  if (window.relayHosted) {
    try {
      const initial = await window.relayHosted.open();
      if (pageActive) initialize(initial);
    } catch (error) {
      if (pageActive) {
        updateStatus("连接中断 · 正在重连", "off");
        toast(error.message);
        reconnectTimer = setTimeout(connect, 2400);
      }
    }
    return;
  }
  const socket = new WebSocket(
    (location.protocol === "https:" ? "wss:" : "ws:") +
      "//" +
      location.host +
      "/api/live",
  );
  ws = socket;
  socket.onmessage = (event) => {
    if (ws !== socket || state.connected) return;
    initialize(JSON.parse(event.data));
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    const hadSession = state.connected;
    Object.assign(state, {
      connected: false,
      token: null,
      room: null,
      config: {},
    });
    drafts.clear();
    confirmations.clear();
    outbox.clear();
    pending.clear();
    navigation++;
    if ($("modal").open) $("modal").close();
    closeSide();
    hideSelection();
    render();
    updateStatus("连接中断 · 正在重连", "off");
    if (hadSession && pageActive)
      toast("临时连接已中断，重连后将开启新的会话。");
    if (pageActive) reconnectTimer = setTimeout(connect, 1800);
  };
}
window.addEventListener("pagehide", () => {
  pageActive = false;
  clearTimeout(reconnectTimer);
  if (window.relayHosted) window.relayHosted.close?.();
  if (ws) ws.close();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
function hideSelection() {
  selectionTarget = null;
  $("ask-selection").hidden = true;
}
function setRoom(room) {
  if (state.room?.id !== room.id) closeSide();
  // Switching rooms may return a GET snapshot taken just before a POST committed.
  const latest = confirmations.get(room.id);
  if (latest && latest.messages.length > room.messages.length) {
    room = { ...room, title: latest.title, messages: latest.messages };
  }
  // A refresh can confirm an earlier POST whose response was interrupted.
  for (const message of room.messages) outbox.delete(message.request_id);
  hideSelection();
  state.room = room;
  render();
}
function keyed(person) {
  return (state.room?.id || "") + ":" + person;
}
function newPanel(person) {
  const node = el("article", "panel " + person.toLowerCase());
  node.append($("panel-template").content.cloneNode(true));
  node.querySelector(".avatar").textContent = person;
  node.querySelector("h2").textContent = "对话者 " + person;
  node.querySelector("small").textContent = "参与者视角";
  const chip = node.querySelector(".chip"),
    field = node.querySelector("textarea"),
    send = node.querySelector(".send");
  chip.firstElementChild.append(icon("globe"));
  chip.lastElementChild.append(icon("down"));
  chip.setAttribute("aria-label", "配置对话者 " + person + " 的语言");
  chip.onclick = () => openLanguages(person);
  field.setAttribute("aria-label", "对话者 " + person + " 的消息");
  send.setAttribute("aria-label", "以对话者 " + person + " 身份发送");
  send.title = "发送消息";
  send.append(icon("send"));
  field.oninput = () => {
    drafts.set(keyed(person), field.value);
    paintComposer(person);
  };
  field.onkeydown = (event) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault();
      node.querySelector("form").requestSubmit();
    }
  };
  node.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    sendMessage(person);
  };
  $("panels").append(node);
  panels[person] = {
    node,
    chip,
    field,
    send,
    log: node.querySelector(".log"),
    status: node.querySelector(".composer-foot span"),
  };
  panels[person].log.setAttribute(
    "aria-label",
    "对话者 " + person + " 的消息记录",
  );
}
function emptyPanel(person, lang, peerLang) {
  const wrap = el("div", "empty-content"),
    art = el("div", "art");
  art.setAttribute("aria-hidden", "true");
  art.append(
    el("span", "paper", glyph(peerLang)),
    el("span", "paper top", glyph(lang)),
  );
  wrap.append(
    art,
    el("h3", "", "等待第一条消息"),
    el(
      "p",
      "",
      "用" +
        language(lang) +
        "发言，对方将在自己的窗口看到" +
        language(peerLang) +
        "译文。",
    ),
  );
  return wrap;
}
function render() {
  const room = state.room,
    messages = room?.messages || [];
  const unconfirmed = Array.from(outbox.values()).filter(
    (entry) => entry.roomId === room?.id,
  );
  $("room-title").textContent = room?.title || "当前会话";
  $("message-count").textContent =
    messages.length + unconfirmed.length + " 条消息";
  for (const id of ["new-room", "rooms", "languages", "config", "example"])
    $(id).disabled = !state.connected;
  for (const person of people) {
    const pane = panels[person],
      langs = room?.languages || { A: "zh", B: "en" };
    pane.chip.children[1].textContent = language(langs[person]);
    pane.chip.disabled = !state.connected;
    const ownOutbox = unconfirmed.filter((entry) => entry.speaker === person);
    const empty = messages.length + ownOutbox.length === 0;
    pane.log.classList.toggle("empty", empty);
    pane.log.replaceChildren();
    if (empty)
      pane.log.append(emptyPanel(person, langs[person], langs[other(person)]));
    else {
      for (const message of messages)
        pane.log.append(messageNode(message, person));
      for (const entry of ownOutbox) pane.log.append(outboxNode(entry));
    }
    pane.log.scrollTop = pane.log.scrollHeight;
    const draft = drafts.get(keyed(person)) || "";
    if (pane.field.value !== draft) pane.field.value = draft;
    pane.field.placeholder = "用" + language(langs[person]) + "输入消息…";
    paintComposer(person);
  }
}
function paintComposer(person) {
  const pane = panels[person],
    sending = pending.get(state.room?.id);
  pane.field.disabled = !state.connected;
  pane.send.disabled =
    !state.connected || !!sending || !pane.field.value.trim();
  pane.status.textContent = sending
    ? sending === person
      ? "正在结合上下文翻译…"
      : "等待对方译文…"
    : "以 " + person + " 身份发送";
}
function sendMessage(person) {
  const room = state.room,
    pane = panels[person],
    text = pane.field.value.trim();
  if (!room || !text || pending.has(room.id)) return;
  if (!state.config.configured) {
    openConfig("先连接翻译模型，已输入的消息会保留。");
    return;
  }
  const entry = {
    id: crypto.randomUUID(),
    roomId: room.id,
    speaker: person,
    text,
    source: room.languages[person],
    target: room.languages[other(person)],
    created: new Date().toISOString(),
    error: "",
  };
  outbox.set(entry.id, entry);
  drafts.delete(keyed(person));
  pane.field.value = "";
  deliver(entry);
}
async function deliver(entry) {
  if (pending.has(entry.roomId) || !outbox.has(entry.id)) return;
  const room = state.room;
  if (!room || room.id !== entry.roomId) return;
  if (
    room.languages[entry.speaker] !== entry.source ||
    room.languages[other(entry.speaker)] !== entry.target
  ) {
    entry.error =
      "重试此消息前，请将对话语言恢复为" +
      language(entry.source) +
      " → " +
      language(entry.target) +
      "。";
    render();
    return;
  }
  pending.set(room.id, entry.speaker);
  entry.error = "";
  render();
  let result;
  try {
    result = await api("/rooms/" + room.id + "/messages", "POST", {
      speaker: entry.speaker,
      text: entry.text,
      request_id: entry.id,
    });
    outbox.delete(entry.id);
    confirmations.set(room.id, result);
  } catch (err) {
    entry.error = err.message || "请检查网络连接后重试。";
  } finally {
    pending.delete(room.id);
    if (state.room?.id === room.id) {
      if (result) setRoom(result);
      else render();
    }
  }
}
function outboxNode(entry) {
  const row = el("div", "message mine");
  const meta = el("div", "meta");
  const time = new Date(entry.created).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  meta.append(el("span", "", "我 · 原文"), el("time", "", time));
  const bubble = el("div", "bubble", entry.text);
  bubble.dir = "auto";
  bubble.lang = entry.source;
  const delivery = el("div", "delivery" + (entry.error ? " failed" : ""));
  if (entry.error) {
    const retry = el("button", "text-action", "重试翻译");
    retry.type = "button";
    retry.disabled = pending.has(entry.roomId);
    retry.onclick = () => deliver(entry);
    delivery.append(el("span", "", "翻译失败 · " + entry.error), retry);
  } else {
    delivery.textContent = "正在翻译…";
  }
  row.append(meta, bubble, delivery);
  return row;
}
function messageNode(message, viewer) {
  const mine = message.speaker === viewer,
    view = mine ? "original" : "translation";
  const row = el("div", "message" + (mine ? " mine" : ""));
  const meta = el("div", "meta"),
    date = new Date(message.created_at);
  meta.append(
    el(
      "span",
      "",
      mine ? "我 · 原文" : "对话者 " + message.speaker + " · 译文",
    ),
  );
  if (!Number.isNaN(date.getTime()))
    meta.append(
      el(
        "time",
        "",
        date.toLocaleTimeString("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
      ),
    );
  const bubble = el("div", "bubble");
  let characterOffset = 0;
  bubble.dir = "auto";
  bubble.lang = mine ? message.source_lang : message.target_lang;
  Object.assign(bubble.dataset, { messageId: message.id, viewer, view });
  if (mine || !message.segments?.length)
    bubble.textContent = mine ? message.original : message.translation;
  else
    for (const segment of message.segments) {
      const start = characterOffset;
      characterOffset += Array.from(segment.text).length;
      if (!segment.note) {
        bubble.append(document.createTextNode(segment.text));
        continue;
      }
      const term = el("button", "term", segment.text);
      term.type = "button";
      term.setAttribute("aria-expanded", "false");
      term.onclick = () => {
        if (window.getSelection()?.toString().length) return;
        const open = term.getAttribute("aria-expanded") === "true";
        row.querySelector(".note")?.remove();
        row
          .querySelectorAll(".term")
          .forEach((t) => t.setAttribute("aria-expanded", "false"));
        if (open) return;
        term.setAttribute("aria-expanded", "true");
        const note = el("div", "note"),
          desc = el("p", "", segment.note),
          ask = el("button", "text-action", "问问 AI");
        desc.dir = "auto";
        desc.lang = message.target_lang;
        ask.onclick = () =>
          openSide({
            message_id: message.id,
            view,
            viewer,
            selection: segment.text,
            selection_start: start,
          });
        note.append(el("strong", "", "语义注释"), desc, ask);
        row.append(note);
        if (
          note.getBoundingClientRect().bottom >
          panels[viewer].log.getBoundingClientRect().bottom
        )
          note.scrollIntoView({ block: "nearest", behavior: "instant" });
      };
      bubble.append(term);
    }
  row.append(meta, bubble);
  return row;
}
for (const person of people) newPanel(person);

let modalGeneration = 0;
function modal(title) {
  modalGeneration++;
  $("modal-title").textContent = title;
  const body = $("modal-body");
  body.replaceChildren();
  if (!$("modal").open) $("modal").showModal();
  return body;
}
$("close-modal").onclick = () => $("modal").close();
$("modal").addEventListener("close", () => {
  if ($("modal").open) return;
  modalGeneration++;
  // Clear any key typed into the dialog when it is dismissed.
  $("modal-body").replaceChildren();
});
$("modal").addEventListener("click", (event) => {
  if (event.target !== $("modal")) return;
  const box = $("modal").getBoundingClientRect();
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
    $("modal").close();
});
function field(label, input) {
  const group = el("label", "form-field");
  group.append(el("span", "", label), input);
  return group;
}
function formActions(form, onSubmit, label = "保存") {
  const error = el("p", "modal-error"),
    actions = el("div", "actions");
  error.hidden = true;
  error.setAttribute("role", "alert");
  const cancel = el("button", "button", "取消"),
    submit = el("button", "button solid", label);
  cancel.type = "button";
  cancel.onclick = () => $("modal").close();
  submit.type = "submit";
  actions.append(cancel, submit);
  form.append(error, actions);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const generation = modalGeneration;
    submit.disabled = true;
    error.hidden = true;
    try {
      await onSubmit();
      if (generation === modalGeneration && $("modal").open) $("modal").close();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  };
}
function openLanguages(focusPerson) {
  if (!state.room) return;
  const room = state.room,
    body = modal("对话语言"),
    form = el("form"),
    selects = {};
  form.append(
    el("p", "help", "设置两位对话者的输入和阅读语言。更改将用于接下来的消息。"),
  );
  for (const person of people) {
    const select = el("select");
    for (const [code, name] of Object.entries(state.langs)) {
      const option = el("option", "", name);
      option.value = code;
      select.append(option);
    }
    select.value = room.languages[person];
    selects[person] = select;
    form.append(field("对话者 " + person, select));
  }
  formActions(form, async () => {
    if (selects.A.value === selects.B.value)
      throw Error("请为两位对话者选择不同的语言。");
    if (pending.has(room.id))
      throw Error("请等待当前消息翻译完成后再更改语言。");
    const result = await api("/rooms/" + room.id, "PATCH", {
      languages: { A: selects.A.value, B: selects.B.value },
    });
    if (state.room?.id === room.id) setRoom(result);
    toast("已更新对话语言");
  });
  body.append(form);
  selects[focusPerson || "A"].focus();
}
function openConfig(hint) {
  const cfg = state.config,
    body = modal("模型配置"),
    form = el("form");
  form.append(
    el(
      "p",
      "help",
      hint ||
        "主翻译和语义追问共用一个兼容 OpenAI 接口的模型。配置仅在本页连接期间有效。",
    ),
  );
  const endpoint = el("input"),
    model = el("input"),
    secret = el("input");
  endpoint.type = "url";
  endpoint.placeholder = "https://api.example.com/v1";
  endpoint.value = cfg.base_url || "";
  endpoint.required = true;
  model.placeholder = "输入模型名称";
  model.value = cfg.model || "";
  model.required = true;
  secret.type = "password";
  secret.autocomplete = "off";
  secret.placeholder = cfg.has_key ? "已配置，留空沿用" : "按服务商要求填写";
  for (const input of [endpoint, model, secret]) input.spellcheck = false;
  form.append(
    field("API 地址", endpoint),
    field("模型名称", model),
    field("API Key", secret),
  );
  formActions(form, async () => {
    const body = { base_url: endpoint.value.trim(), model: model.value.trim() };
    if (secret.value.trim()) body.api_key = secret.value.trim();
    state.config = await api("/config", "PUT", body);
    toast("已保存模型配置");
  });
  body.append(form);
  endpoint.focus();
}
async function openRooms() {
  const body = modal("会话管理"),
    generation = modalGeneration;
  body.append(el("p", "help", "正在读取本页的会话…"));
  try {
    const result = await api("/rooms");
    if (generation !== modalGeneration) return;
    const list = el("div", "room-list");
    for (const room of result.rooms) {
      const button = el(
          "button",
          "room-row" + (room.id === state.room?.id ? " current" : ""),
        ),
        title = el("span");
      title.append(
        el("strong", "", room.title),
        el(
          "small",
          "",
          language(room.languages.A) +
            " ⇄ " +
            language(room.languages.B) +
            " · " +
            room.message_count +
            " 条消息",
        ),
      );
      button.append(icon("messages"), title);
      if (room.id === state.room?.id)
        button.append(el("span", "trailing", "当前"));
      button.onclick = () => navigate("/rooms/" + room.id, "GET");
      list.append(button);
    }
    body.replaceChildren(
      el("p", "help", "可在本页打开的会话间切换。关闭页面后会话会清除。"),
      list,
    );
  } catch (err) {
    if (generation === modalGeneration)
      body.replaceChildren(el("p", "modal-error", err.message));
  }
}
async function navigate(path, method, data) {
  const ticket = ++navigation;
  try {
    const room = await api(path, method, data);
    if (ticket !== navigation) return;
    if ($("modal").open) $("modal").close();
    setRoom(room);
  } catch (err) {
    if (ticket === navigation) toast(err.message);
  }
}
$("languages").onclick = () => openLanguages();
$("config").onclick = () => openConfig();
$("rooms").onclick = openRooms;
$("example").onclick = () => navigate("/rooms/example", "POST");
$("new-room").onclick = () =>
  navigate("/rooms", "POST", { languages: { ...state.room.languages } });

function readSelection() {
  if ($("modal").open || !state.room) {
    hideSelection();
    return;
  }
  const selection = window.getSelection();
  if (!selection || !selection.rangeCount || selection.isCollapsed) {
    hideSelection();
    return;
  }
  const range = selection.getRangeAt(0);
  const nearestBubble = (node) =>
    (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(
      ".bubble",
    );
  const bubble = nearestBubble(range.startContainer);
  if (
    !bubble?.dataset.messageId ||
    nearestBubble(range.endContainer) !== bubble
  ) {
    hideSelection();
    return;
  }
  const raw = range.toString();
  const text = raw.trim();
  if (!text || Array.from(text).length > 16000) {
    hideSelection();
    return;
  }
  const rect = range.getBoundingClientRect();
  const logRect = bubble.closest(".log").getBoundingClientRect();
  if (
    rect.bottom < Math.max(0, logRect.top) ||
    rect.top > Math.min(innerHeight, logRect.bottom)
  ) {
    hideSelection();
    return;
  }
  const prefix = range.cloneRange();
  prefix.selectNodeContents(bubble);
  prefix.setEnd(range.startContainer, range.startOffset);
  const skipped = raw.slice(0, raw.length - raw.trimStart().length);
  selectionTarget = {
    message_id: bubble.dataset.messageId,
    view: bubble.dataset.view,
    viewer: bubble.dataset.viewer,
    selection: text,
    selection_start: Array.from(prefix.toString() + skipped).length,
  };
  const ask = $("ask-selection");
  ask.hidden = false;
  ask.style.left =
    Math.max(6, Math.min(innerWidth - ask.offsetWidth - 6, rect.left)) + "px";
  ask.style.top =
    Math.max(
      5,
      Math.min(
        innerHeight - ask.offsetHeight - 5,
        rect.top - ask.offsetHeight - 7,
      ),
    ) + "px";
}
document.addEventListener("selectionchange", readSelection);
document.addEventListener(
  "scroll",
  () => {
    if (selectionTarget) readSelection();
  },
  true,
);
window.addEventListener("resize", () => {
  if (selectionTarget) readSelection();
});
$("ask-selection").onpointerdown = (event) => event.preventDefault();
$("ask-selection").onclick = () => {
  if (selectionTarget) openSide({ ...selectionTarget });
};
function closeSide() {
  const old = side;
  side = null;
  $("side-chat").hidden = true;
  $("side-log").replaceChildren();
  $("side-input").value = "";
  $("quote").textContent = "";
  if (old?.id && state.token)
    api("/rooms/" + old.room + "/side/" + old.id, "DELETE").catch(() => {});
}
$("close-side").onclick = closeSide;
function sideLine(text, cls) {
  const node = el("div", "side-line " + (cls || ""), text);
  node.dir = "auto";
  $("side-log").append(node);
  $("side-log").scrollTop = $("side-log").scrollHeight;
  return node;
}
function paintSide() {
  const allowed = !!side?.id && !side.waiting;
  $("side-input").disabled = !allowed;
  $("side-form").querySelector("button").disabled =
    !allowed || !$("side-input").value.trim();
}
async function openSide(target) {
  if (!state.room) return;
  hideSelection();
  window.getSelection()?.removeAllRanges();
  closeSide();
  const chat = {
    room: state.room.id,
    id: null,
    waiting: true,
    token: state.token,
  };
  side = chat;
  $("side-chat").hidden = false;
  $("quote").textContent = target.selection;
  paintSide();
  if (!state.config.configured) {
    const notice = sideLine("连接翻译模型后，可以结合当前对话解释所选文字。");
    const configure = el("button", "text-action retry", "配置模型");
    configure.onclick = () => openConfig();
    const retry = el("button", "text-action retry", "重新提问");
    retry.onclick = () => openSide(target);
    notice.append(configure, retry);
    return;
  }
  const loading = sideLine("正在结合会话理解这段话…");
  try {
    const result = await api("/rooms/" + chat.room + "/side", "POST", target);
    if (side !== chat) {
      if (state.token === chat.token)
        api("/rooms/" + chat.room + "/side/" + result.id, "DELETE").catch(
          () => {},
        );
      return;
    }
    chat.id = result.id;
    loading.remove();
    sideLine(result.reply);
  } catch (err) {
    if (side !== chat) return;
    loading.textContent = err.message;
    const retry = el("button", "text-action retry", "重试");
    retry.onclick = () => openSide(target);
    loading.append(retry);
  } finally {
    if (side === chat) {
      chat.waiting = false;
      paintSide();
    }
  }
}
$("side-input").oninput = paintSide;
$("side-input").onkeydown = (event) => {
  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229
  ) {
    event.preventDefault();
    $("side-form").requestSubmit();
  }
};
$("side-form").onsubmit = async (event) => {
  event.preventDefault();
  const chat = side,
    input = $("side-input"),
    text = input.value.trim();
  if (!text || !chat?.id || chat.waiting) return;
  chat.waiting = true;
  input.value = "";
  paintSide();
  const user = sideLine(text, "user"),
    loading = sideLine("正在思考…");
  try {
    const result = await api(
      "/rooms/" + chat.room + "/side/" + chat.id,
      "POST",
      { text },
    );
    if (side === chat) {
      loading.remove();
      sideLine(result.reply);
    }
  } catch (err) {
    if (side === chat) {
      user.remove();
      loading.textContent = err.message;
      input.value = text;
    }
  } finally {
    if (side === chat) {
      chat.waiting = false;
      paintSide();
      input.focus();
    }
  }
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("modal").open) {
    hideSelection();
    if (side) closeSide();
  }
});
render();
connect();
