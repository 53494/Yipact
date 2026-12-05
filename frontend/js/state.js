/**
 * 译拍即合 Yipact v2 — Per-Tab Identity, Theme Engine & Reactive State Store
 */

import { currentLocale, languageNames, languageTag, loadLocale, setLocale, t } from "./i18n.js";

const CLIENT_ID_KEY = "yipact_client_id";
const THEME_KEY = "yipact_theme";
const ACCENT_COLOR_KEY = "yipact_accent_color";

function generateUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getClientId() {
  try {
    let id = sessionStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = generateUuid();
      sessionStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    if (!window.__yipactFallbackClientId) {
      window.__yipactFallbackClientId = generateUuid();
    }
    return window.__yipactFallbackClientId;
  }
}

function readStoredThemeMode() {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    // ignore storage errors
  }
  return "system";
}

function readStoredAccentColor() {
  try {
    const raw = localStorage.getItem(ACCENT_COLOR_KEY);
    if (raw === "ocean" || raw === "blue") return raw;
  } catch {
    // ignore storage errors
  }
  return "ocean";
}

function resolveTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  const prefersDark =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  return prefersDark ? "dark" : "light";
}

export const store = {
  clientId: getClientId(),
  themeMode: readStoredThemeMode(), // "light" | "dark" | "system"
  accentColor: readStoredAccentColor(), // "ocean" | "blue"
  resolvedTheme: resolveTheme(readStoredThemeMode()),
  view: "home", // "home" | "waiting" | "chat"
  user: null,
  accountReady: false,
  replay: false,
  leavingCode: null,
  languages: languageNames,
  profile: {
    language: "zh",
    display_name: "",
    llm: {
      base_url: "",
      model: "",
      has_key: false,
      configured: false,
      using_default: true,
    },
  },
  meeting: null, // Snapshot: { code, formatted_code, title, status, role, me, peer, documents, messages, memo }
  wsState: "idle", // "idle" | "connecting" | "connected" | "reconnecting"
  meetingEndedReason: "",
  pendingMessages: new Map(), // request_id -> optimistic local message
  activeInsightMessageId: null,
};

const listeners = new Set();

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emit(topic = "all") {
  for (const fn of listeners) {
    try {
      fn(topic, store);
    } catch (err) {
      console.error("[Yipact store listener error]", err);
    }
  }
}

/* ---------- Theme Engine ---------- */

let themeMediaBound = false;

export function applyThemeDom() {
  store.resolvedTheme = resolveTheme(store.themeMode);
  document.documentElement.dataset.theme = store.resolvedTheme;
  document.documentElement.dataset.accent = store.accentColor;
}

export function initTheme() {
  applyThemeDom();
  if (!themeMediaBound && typeof window !== "undefined" && window.matchMedia) {
    themeMediaBound = true;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (store.themeMode === "system") {
        applyThemeDom();
        emit("theme");
      }
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
    } else if (typeof mq.addListener === "function") {
      mq.addListener(onChange);
    }
  }
}

export function setThemeMode(mode) {
  if (mode !== "light" && mode !== "dark" && mode !== "system") return;
  store.themeMode = mode;
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // ignore storage errors
  }
  applyThemeDom();
  emit("theme");
}

export function setAccentColor(color) {
  if (color !== "ocean" && color !== "blue") return;
  store.accentColor = color;
  try {
    localStorage.setItem(ACCENT_COLOR_KEY, color);
  } catch {
    // ignore storage errors
  }
  applyThemeDom();
  emit("theme");
}

export function themeModeLabel(mode = store.themeMode) {
  return t("theme." + mode);
}

/* ---------- View, Profile & Meeting Store Mutations ---------- */

export function setView(nextView) {
  if (store.view === nextView) return;
  store.view = nextView;
  emit("view");
}

export async function setProfile(profile) {
  if (!profile) return;
  let changed = false;
  if (profile.language) {
    await loadLocale(profile.language);
    changed = setLocale(profile.language);
    try { sessionStorage.setItem("yipact_language", currentLocale()); } catch { /* storage unavailable */ }
  }
  store.profile = {
    ...store.profile,
    ...profile,
    llm: {
      ...store.profile.llm,
      ...(profile.llm || {}),
    },
  };
  if (!store.replay && store.meeting?.me && profile.language) {
    store.meeting.me = { ...store.meeting.me, language: profile.language };
  }
  emit(changed ? "locale" : "profile");
}

export function sameMeetingRound(left, right) {
  return Boolean(left?.code && right?.code && left.code === right.code && left.round_id === right.round_id);
}

export function setMeeting(snapshot) {
  if (!snapshot) {
    store.meeting = null;
    store.meetingEndedReason = "";
    store.activeInsightMessageId = null;
    store.pendingMessages.clear();
    emit("meeting");
    return;
  }

  const normalizedMemo =
    snapshot.memo && typeof snapshot.memo === "object"
      ? {
          content: String(snapshot.memo.content || ""),
          updated_at: snapshot.memo.updated_at || "",
        }
      : sameMeetingRound(store.meeting, snapshot)
        ? store.meeting.memo || { content: "", updated_at: "" }
        : { content: "", updated_at: "" };

  const normalized = {
    ...snapshot,
    me: snapshot.me && { ...snapshot.me, language: snapshot.me.language || store.profile.language },
    code: stripMeetingCode(snapshot.code || snapshot.formatted_code || ""),
    formatted_code:
      snapshot.formatted_code || formatMeetingCode(snapshot.code || ""),
    documents: Array.isArray(snapshot.documents) ? [...snapshot.documents] : [],
    messages: Array.isArray(snapshot.messages) ? [...snapshot.messages] : [],
    memo: normalizedMemo,
  };

  if (!sameMeetingRound(store.meeting, normalized)) {
    store.pendingMessages.clear();
    store.activeInsightMessageId = null;
    store.meetingEndedReason = "";
  }
  for (const msg of normalized.messages) {
    if (msg.request_id && store.pendingMessages.has(msg.request_id)) {
      store.pendingMessages.delete(msg.request_id);
    }
  }

  store.meeting = normalized;
  if (normalized.status !== "ended") {
    store.meetingEndedReason = "";
  }
  emit("meeting");
}

export function setMeetingMemo(memoData) {
  if (!store.meeting || !memoData) return;
  store.meeting.memo = {
    content: String(memoData.content ?? ""),
    updated_at: memoData.updated_at || new Date().toISOString(),
  };
  emit("memo");
}

export function setActiveInsightMessageId(messageId) {
  const next = messageId || null;
  if (store.activeInsightMessageId === next) return;
  store.activeInsightMessageId = next;
  emit("activeInsight");
}

export function upsertMessage(message) {
  if (!store.meeting || !message) return false;
  if (message.request_id && store.pendingMessages.has(message.request_id)) {
    store.pendingMessages.delete(message.request_id);
  }
  const list = store.meeting.messages || [];
  const idx = list.findIndex(
    (m) =>
      (message.id && m.id === message.id) ||
      (message.request_id && m.request_id === message.request_id),
  );
  let isNew = false;
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...message };
  } else {
    list.push(message);
    isNew = true;
  }
  store.meeting.messages = list;
  emit("messages");
  return isNew;
}

export function addDocumentToMeeting(doc) {
  if (!store.meeting || !doc) return;
  const list = store.meeting.documents || [];
  const docId = doc.doc_id || doc.id;
  const exists = list.some((d) => (d.doc_id || d.id) === docId);
  if (!exists) {
    list.push(doc);
    store.meeting.documents = list;
    emit("documents");
  }
}

export function removeDocumentFromMeeting(docId) {
  if (!store.meeting) return;
  store.meeting.documents = (store.meeting.documents || []).filter(
    (d) => (d.doc_id || d.id) !== docId,
  );
  emit("documents");
}

export function setWsState(wsState) {
  if (store.wsState === wsState) return;
  store.wsState = wsState;
  emit("ws");
}

/* ---------- Segment & Insight Helpers ---------- */

export function normalizeSegmentKind(seg) {
  if (!seg) return "plain";
  const k = seg.kind;
  if (k === "term" || k === "phrase" || k === "doc_ref" || k === "plain") {
    if (k === "plain") {
      if (Array.isArray(seg.refs) && seg.refs.length > 0) return "doc_ref";
      if (seg.note && String(seg.note).trim()) return "phrase";
    }
    return k;
  }
  if (Array.isArray(seg.refs) && seg.refs.length > 0) return "doc_ref";
  if (seg.note && String(seg.note).trim()) return "phrase";
  return "plain";
}

function cleanInsightStr(val) {
  if (typeof val !== "string") return "";
  const t = val.trim();
  if (!t) return "";
  const lower = t.toLowerCase();
  if (["none", "null", "n/a", "无", "暂无"].includes(lower)) return "";
  return t;
}

export function normalizeInsights(insights) {
  if (!insights || typeof insights !== "object") return null;
  const subtext = cleanInsightStr(insights.subtext);
  const risk = cleanInsightStr(insights.risk);
  const uncertainty = cleanInsightStr(insights.uncertainty);
  const suggested_questions = Array.isArray(insights.suggested_questions)
    ? insights.suggested_questions
        .map((q) => cleanInsightStr(q))
        .filter(Boolean)
        .slice(0, 3)
    : [];
  if (!subtext && !risk && !uncertainty && suggested_questions.length === 0) {
    return null;
  }
  return { subtext, risk, suggested_questions, uncertainty };
}

/* ---------- Formatting Helpers ---------- */

export function stripMeetingCode(raw) {
  return String(raw || "")
    .replace(/\D+/g, "")
    .slice(0, 9);
}

export function formatMeetingCode(raw) {
  const digits = stripMeetingCode(raw);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 9)}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const displayLanguages = new Map();
export function langLabel(code) {
  if (!code) return t("ui.unset");
  const locale = currentLocale();
  if (!Object.hasOwn(languageNames, code) || typeof Intl.DisplayNames !== "function") {
    return store.languages[code] || code;
  }
  if (!displayLanguages.has(locale)) displayLanguages.set(locale, new Intl.DisplayNames(locale, { type: "language" }));
  return displayLanguages.get(locale).of(languageTag(code));
}

export function langGlyph(code) {
  const map = {
    zh: "文",
    "zh-CN": "文",
    "zh-Hans": "文",
    "zh-Hant": "字",
    en: "Aa",
    ja: "あ",
    ko: "한",
    fr: "Fr",
    de: "De",
    es: "Es",
    ru: "Я",
    ar: "ع",
    pt: "Pt",
    it: "It",
    yue: "粵",
  };
  return map[code] || String(code || "?").slice(0, 2).toUpperCase();
}

export function formatTime(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(currentLocale(), {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function modelSummaryText(llm) {
  if (!llm?.configured) return t("settings.setup");
  return [llm.model, t(llm.using_default ? "settings.default" : "settings.custom")].filter(Boolean).join(" · ");
}

export async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function fileExtension(filename) {
  const name = String(filename || "");
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "FILE";
  return name.slice(dot + 1).toLowerCase().slice(0, 4) || "FILE";
}
