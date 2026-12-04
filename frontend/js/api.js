/**
 * 译拍即合 Yipact — REST API Client & Auto-Reconnecting WebSocket Manager
 */

import { currentLocale, t } from "./i18n.js";
import { getClientId, stripMeetingCode } from "./state.js";

// The original services expose human-readable detail. Preserve those details for
// existing clients, and resolve typed or older errors at the API boundary.
const legacyErrorKeys = new Map([
  ["会议不存在或已结束。", "error.meeting"], ["找不到会议。", "error.meeting"],
  ["会议已结束。", "error.meeting"], ["会议已满。", "error.full"],
  ["会议已满或你已参加其他会议。", "error.full"], ["会议已满或已结束。", "error.full"],
  ["无法解析文件，请检查文件格式。", "error.parse"], ["无法读取 Word 正文。", "error.parse"],
  ["请输入九位数字会议码。", "home.codeInvalid"], ["请输入 9 位会议码。", "home.codeInvalid"],
]);
const errorKeys = {
  file_unreadable: "error.parse", file_type: "error.format", file_size: "error.uploadSize",
  archive_size: "error.archiveSize", meeting_missing: "error.meeting", meeting_active: "error.activeMeeting",
  meeting_full: "error.full", model_config: "error.model",
};

const statusErrors = {403: "error.forbidden", 409: "error.conflict", 413: "error.uploadSize", 415: "error.format", 502: "error.model", 504: "error.model"};

export function localizeError(detail, status, fallbackKey = "error.request") {
  if (Object.hasOwn(errorKeys, detail)) return t(errorKeys[detail]);
  if (typeof detail === "string" && detail.startsWith("error.") && t(detail) !== detail) return t(detail);
  if (currentLocale() === "zh" && typeof detail === "string" && detail.trim()) return detail;
  return t(legacyErrorKeys.get(detail) || statusErrors[status] || fallbackKey);
}

function requestError(body, status, fallback) {
  const detail = body?.code || body?.detail || body?.message || body?.error;
  return Object.assign(new Error(localizeError(detail, status, fallback)), { detail, status });
}

export async function apiRequest(path, { method = "GET", body, isFormData = false } = {}) {
  const headers = {
    "X-Client-Id": getClientId(),
  };

  let fetchBody;
  if (isFormData) {
    fetchBody = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    fetchBody = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: fetchBody,
    });
  } catch {
    throw requestError({code:"error.network"}, 0);
  }

  const parsed =
    response.status === 204 ? {} : await response.json().catch(() => null);

  if (!response.ok) {
    throw requestError(parsed, response.status);
  }
  return parsed ?? {};
}

/* ---------- REST Endpoints ---------- */

export function fetchBootstrap() {
  return apiRequest("/api/bootstrap");
}

export function updateLanguage(language) {
  return apiRequest("/api/client/language", {
    method: "PUT",
    body: { language },
  });
}

export function updateLlm(payload) {
  return apiRequest("/api/client/llm", {
    method: "PUT",
    body: payload,
  });
}

export function uploadDocument(file, meetingCode = "") {
  const fd = new FormData();
  fd.append("file", file);
  const cleanCode = stripMeetingCode(meetingCode);
  if (cleanCode) {
    fd.append("meeting_code", cleanCode);
  }
  return apiRequest("/api/documents/upload", {
    method: "POST",
    body: fd,
    isFormData: true,
  });
}

export function deleteDocument(docId) {
  return apiRequest(`/api/documents/${encodeURIComponent(docId)}`, {
    method: "DELETE",
  });
}

export function listMeetingDocuments(code) {
  return apiRequest(`/api/meetings/${encodeURIComponent(stripMeetingCode(code))}/documents`);
}

export function fetchDocumentContent(code, docId) {
  return apiRequest(
    `/api/meetings/${encodeURIComponent(stripMeetingCode(code))}/documents/${encodeURIComponent(docId)}/content`,
  );
}

export function createMeeting({ language, title = "", doc_ids = [] }) {
  const payload = { language, doc_ids };
  const cleanTitle = String(title || "").trim();
  if (cleanTitle) {
    payload.title = cleanTitle;
  }
  return apiRequest("/api/meetings", {
    method: "POST",
    body: payload,
  });
}

export function joinMeeting({ code, language }) {
  return apiRequest("/api/meetings/join", {
    method: "POST",
    body: { code: stripMeetingCode(code), language },
  });
}

export function getMeeting(code) {
  return apiRequest(`/api/meetings/${encodeURIComponent(stripMeetingCode(code))}`);
}

export function leaveMeeting(code) {
  return apiRequest(`/api/meetings/${encodeURIComponent(stripMeetingCode(code))}/leave`, {
    method: "POST",
  });
}

export function sendSessionMessage(code, { text, request_id }) {
  return apiRequest(`/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/messages`, {
    method: "POST",
    body: { text, request_id },
  });
}

export function retrySessionMessage(code, messageId) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/messages/${encodeURIComponent(messageId)}/retry`,
    { method: "POST" },
  );
}

export function openSideChat(code, { message_id, view, selection, selection_start }) {
  return apiRequest(`/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/side`, {
    method: "POST",
    body: { message_id, view, selection, selection_start },
  });
}

export function sendSideMessage(code, sideId, { text }) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/side/${encodeURIComponent(sideId)}`,
    {
      method: "POST",
      body: { text },
    },
  );
}

export function closeSideChat(code, sideId) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/side/${encodeURIComponent(sideId)}`,
    { method: "DELETE" },
  );
}

/* ---------- v2 Private Memo & Export Endpoints ---------- */

export function getMemo(code) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/memo`,
  );
}

export function updateMemo(code, content) {
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/memo`,
    {
      method: "PUT",
      body: { content },
    },
  );
}

export function aiAssistMemo(code, { current_content, instruction } = {}) {
  const body = {};
  if (current_content !== undefined) body.current_content = current_content;
  if (instruction) body.instruction = instruction;
  return apiRequest(
    `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/memo/ai-assist`,
    {
      method: "POST",
      body,
    },
  );
}

function parseContentDispositionFilename(header, fallback) {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through
    }
  }
  const asciiMatch = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (asciiMatch && asciiMatch[1]) {
    return asciiMatch[1].trim();
  }
  return fallback;
}

export async function exportMemo(code, { format, content, filename } = {}) {
  const payload = { format };
  if (content !== undefined) payload.content = content;
  if (filename) payload.filename = filename;

  let response;
  try {
    response = await fetch(
      `/api/sessions/${encodeURIComponent(stripMeetingCode(code))}/memo/export`,
      {
        method: "POST",
        headers: {
          "X-Client-Id": getClientId(),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
  } catch {
    throw requestError({code:"error.network"}, 0);
  }

  if (!response.ok) {
    const errJson = await response.json().catch(() => null);
    throw requestError(errJson, response.status);
  }

  const blob = await response.blob();
  const cd = response.headers.get("Content-Disposition") || "";
  const defaultName = `${filename || "yipact-memo"}.${format}`;
  const downloadName = parseContentDispositionFilename(cd, defaultName);
  return { blob, filename: downloadName };
}

/* ---------- v2 Feedback Endpoint ---------- */

export function submitFeedback({ content, email, meta = {} }) {
  return apiRequest("/api/feedback", {
    method: "POST",
    body: { content, email, meta },
  });
}

/* ---------- Auto-Reconnecting Session WebSocket ---------- */

export class SessionSocket {
  constructor({ onEvent, onStatusChange }) {
    this.onEvent = onEvent;
    this.onStatusChange = onStatusChange;
    this.ws = null;
    this.code = null;
    this.closedByUser = false;
    this.attempt = 0;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
  }

  connect(meetingCode) {
    const clean = stripMeetingCode(meetingCode);
    if (!clean) return;
    if (this.code === clean && this.ws && this.ws.readyState <= WebSocket.OPEN) {
      return;
    }
    this.disconnect();
    this.code = clean;
    this.closedByUser = false;
    this.attempt = 0;
    this._open();
  }

  _open() {
    if (this.closedByUser || !this.code) return;
    this._clearTimers();

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/ws/sessions/${encodeURIComponent(
      this.code,
    )}?client_id=${encodeURIComponent(getClientId())}`;

    this.onStatusChange?.(this.attempt === 0 ? "connecting" : "reconnecting");

    let socket;
    try {
      socket = new WebSocket(url);
    } catch {
      this._scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.attempt = 0;
      this.onStatusChange?.("connected");
      this._startHeartbeat();
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try {
        const packet = JSON.parse(event.data);
        if (packet && packet.type) {
          this.onEvent?.(packet.type, packet.payload ?? packet);
        }
      } catch (err) {
        console.warn("[Yipact WS] Failed to parse message:", err);
      }
    };

    socket.onerror = () => {
      // onclose will handle reconnection cleanly
    };

    socket.onclose = (event) => {
      if (this.ws !== socket) return;
      this._stopHeartbeat();
      this.ws = null;

      // Normal policy/not-found close codes (e.g. 4404, 4403) should not hammer server forever
      if (this.closedByUser || event.code === 4404 || event.code === 4403) {
        this.onStatusChange?.("idle");
        return;
      }
      this._scheduleReconnect();
    };
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // Ignore send errors; close handler will reconnect
        }
      }
    }, 20000);
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this.closedByUser || !this.code) return;
    this.attempt += 1;
    this.onStatusChange?.("reconnecting");
    const delay = Math.min(6000, 1100 + this.attempt * 900);
    this.reconnectTimer = setTimeout(() => {
      this._open();
    }, delay);
  }

  _clearTimers() {
    this._stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  disconnect() {
    this.closedByUser = true;
    this.code = null;
    this._clearTimers();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close(1000, "client_disconnect");
      } catch {
        // Ignore
      }
    }
    this.onStatusChange?.("idle");
  }
}
