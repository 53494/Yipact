/**
 * 译拍即合 Yipact — Application Bootstrap, WebSocket Orchestrator & Router
 */

import { fetchAccount, fetchBootstrap, getMeeting, getReplay, SessionSocket } from "./api.js";
import { loadLocale, setLocale, t } from "./i18n.js";
import { el } from "./icons.js";
import {
  addDocumentToMeeting,
  emit,
  initTheme,
  removeDocumentFromMeeting,
  sameMeetingRound,
  setMeeting,
  setProfile,
  setView,
  setWsState,
  store,
  subscribe,
  upsertMessage,
} from "./state.js";
import { createChatController } from "./ui_chat.js";
import { createHomeController } from "./ui_home.js";
import { closeLanguagePopover } from "./ui_language.js";
import { closeSettingsModal, openSettingsModal, refreshSettingsLocale } from "./ui_settings.js";

initTheme();
// Restore the tab's labels before mounting. Bootstrap still owns the server profile.
try {
  const language = sessionStorage.getItem("yipact_language");
  if (language && Object.hasOwn(store.languages, language)) {
    await loadLocale(language);
    store.profile.language = language;
  }
} catch { /* Bootstrap can retry loading the language pack. */ }
setLocale(store.profile.language);

/* ==================== Global Toast Helper ==================== */
const toastContainer = document.getElementById("toast-container");

function showToast(message, type = "info", duration = 3400) {
  if (!toastContainer || !message) return;
  const toast = el("div", `toast toast-${type}`);
  toast.append(el("span", "toast-dot"), el("span", "", message));
  toastContainer.append(toast);

  // Keep max 3 simultaneous toasts clean
  while (toastContainer.children.length > 3) {
    toastContainer.firstElementChild?.remove();
  }

  setTimeout(() => {
    toast.classList.add("is-leaving");
    setTimeout(() => toast.remove(), 240);
  }, duration);
}

/* ==================== DOM View Layers ==================== */
const viewHome = document.getElementById("view-home");
const viewWaiting = document.getElementById("view-waiting");
const viewChat = document.getElementById("view-chat");

function syncViewVisibility() {
  closeLanguagePopover();
  const v = store.view;
  viewHome.classList.toggle("is-active", v === "home");
  viewWaiting.classList.toggle("is-active", v === "waiting");
  viewChat.classList.toggle("is-active", v === "chat");

  viewHome.setAttribute("aria-hidden", v !== "home" ? "true" : "false");
  viewWaiting.setAttribute("aria-hidden", v !== "waiting" ? "true" : "false");
  viewChat.setAttribute("aria-hidden", v !== "chat" ? "true" : "false");
}

/* ==================== Settings Modal Launcher ==================== */
function openSettings({ level = 1, panel = "", hint = "" } = {}) {
  closeLanguagePopover();
  openSettingsModal({ level, panel, hint, showToast });
}

/* ==================== WebSocket Orchestrator ==================== */
const socket = new SessionSocket({
  onStatusChange(status) {
    setWsState(status);
  },
  onEvent(type, payload) {
    if (store.replay) return;
    switch (type) {
      case "pong":
        break;

      case "session.snapshot": {
        const snapshot = payload?.meeting || payload;
        if (!sameMeetingRound(snapshot, store.meeting)) break;
        const prevView = store.view;
        setMeeting(snapshot);
        if (snapshot.status === "active") {
          setView("chat");
          if (prevView === "waiting") {
            showToast(t("ui.peerJoined"), "success");
            setTimeout(() => chatCtrl.focusComposer(), 280);
          }
        } else if (snapshot.status === "waiting") {
          setView("waiting");
        } else if (snapshot.status === "ended") {
          store.meetingEndedReason = t("ui.peerLeft");
          emit("meeting");
        }
        break;
      }

      case "meeting.peer_joined": {
        const prevView = store.view;
        if (payload?.code && Array.isArray(payload?.messages)) {
          setMeeting(payload);
        } else if (store.meeting) {
          store.meeting.status = "active";
          if (payload?.peer) {
            store.meeting.peer = { ...store.meeting.peer, ...payload.peer, online: true };
          } else if (payload?.language || payload?.display_name) {
            store.meeting.peer = {
              ...store.meeting.peer,
              language: payload.language || store.meeting.peer?.language,
              display_name: payload.display_name || store.meeting.peer?.display_name,
              online: true,
            };
          }
          emit("meeting");
        }
        setView("chat");
        if (prevView === "waiting") {
          showToast(t("ui.peerJoined"), "success");
          setTimeout(() => chatCtrl.focusComposer(), 280);
        }
        // Refresh full snapshot quietly in background to guarantee synced state
        if (store.meeting?.code) {
          const meeting = store.meeting;
          getMeeting(meeting)
            .then((snap) => {
              if (!store.replay && sameMeetingRound(store.meeting, snap)) setMeeting(snap);
            })
            .catch(() => {});
        }
        break;
      }

      case "meeting.peer_status": {
        if (!store.meeting) break;
        const peerPatch = payload?.peer || payload || {};
        store.meeting.peer = {
          ...(store.meeting.peer || {}),
          ...(peerPatch.online !== undefined ? { online: peerPatch.online } : {}),
          ...(peerPatch.language ? { language: peerPatch.language } : {}),
          ...(peerPatch.display_name ? { display_name: peerPatch.display_name } : {}),
        };
        emit("meeting");
        break;
      }

      case "meeting.ended": {
        if (!store.meeting) break;
        if (store.leavingCode === store.meeting.code) {
          socket.disconnect();
          break;
        }
        store.meeting.status = "ended";
        store.meetingEndedReason =
          t("ui.peerLeft");
        socket.disconnect();
        emit("meeting");
        showToast(t("ui.peerLeft"), "warning", 4500);
        break;
      }

      case "document.added": {
        const doc = payload?.document || payload;
        if (doc) {
          addDocumentToMeeting(doc);
          if (doc.filename) {
            showToast(t("file.added", { name: doc.filename }), "info");
          }
        }
        break;
      }

      case "document.removed": {
        if (payload?.doc_id) removeDocumentFromMeeting(payload.doc_id);
        break;
      }

      case "message.created":
      case "message.translated":
      case "message.translation_failed": {
        const msg = payload?.message || payload;
        if (msg) {
          upsertMessage(msg);
        }
        break;
      }

      default:
        break;
    }
  },
});

/* ==================== Navigation Helpers ==================== */
const replayKey = "yipact_replay";
const liveKey = "yipact_live_round";
const identityKey = "yipact_identity_changed";
let replayTimer;

function refreshReplayTranslations(meeting) {
  const translating = meeting.messages.filter(message => message.translation_status === "translating");
  if (!translating.length) return;
  replayTimer = setTimeout(async () => {
    if (store.meeting !== meeting || !store.replay) return;
    if (!document.hidden) {
      try {
        const snapshot = await getReplay(meeting);
        if (store.meeting !== meeting || !store.replay) return;
        const pendingIds = new Set(translating.map(message => message.id));
        for (const message of snapshot.messages || []) {
          if (pendingIds.has(message.id) && message.translation_status !== "translating") upsertMessage(message);
        }
      } catch { /* Retry while this replay is open. */ }
    }
    if (store.meeting === meeting && store.replay) refreshReplayTranslations(meeting);
  }, 4000);
}

function enterMeeting(snapshot, { replay = false } = {}) {
  if (!snapshot?.code) return;
  clearTimeout(replayTimer);
  const isSameMeeting = sameMeetingRound(store.meeting, snapshot) && store.replay === replay;
  socket.disconnect();
  if (!isSameMeeting) chatCtrl.resetSessionUi();
  store.replay = replay;
  try {
    const key = replay ? replayKey : liveKey;
    sessionStorage.removeItem(replay ? liveKey : replayKey);
    if (store.user || !replay) sessionStorage.setItem(key, JSON.stringify({
      user: store.user?.id || store.clientId, code: snapshot.code, round_id: snapshot.round_id,
    }));
  } catch { /* Refresh recovery is optional when storage is unavailable. */ }
  setMeeting(snapshot);
  if (!replay && snapshot.status === "waiting") {
    setView("waiting");
  } else {
    setView("chat");
    if (!replay) setTimeout(() => chatCtrl.focusComposer(), 240);
  }
  if (replay) {
    refreshReplayTranslations(store.meeting);
  } else socket.connect(snapshot);
}

function leaveToHome() {
  clearTimeout(replayTimer);
  socket.disconnect();
  store.replay = false;
  store.leavingCode = null;
  try { sessionStorage.removeItem(replayKey); sessionStorage.removeItem(liveKey); } catch {}
  chatCtrl.resetSessionUi();
  closeSettingsModal();
  setMeeting(null);
  setView("home");
}

let reloading = false;
function reloadIdentity(broadcast = false) {
  if (reloading) return;
  reloading = true;
  document.body.hidden = true;
  socket.disconnect();
  try {
    sessionStorage.removeItem(replayKey);
    sessionStorage.removeItem(liveKey);
    sessionStorage.removeItem("yipact_client_id");
    if (broadcast) localStorage.setItem(identityKey, String(Date.now()) + Math.random());
  } catch {}
  location.reload();
}

/* ==================== Initialize Controllers ==================== */
const homeCtrl = createHomeController({
  homeEl: viewHome,
  waitingEl: viewWaiting,
  openSettings,
  onEnterMeeting: enterMeeting,
  onIdentityChange: () => reloadIdentity(true),
  onLeaveToHome: leaveToHome,
  showToast,
});

const chatCtrl = createChatController({
  chatEl: viewChat,
  openSettings,
  onLeaveToHome: leaveToHome,
  showToast,
});

function localizeShell() {
  document.title = "译拍即合 Yipact · " + t("ui.chat");
  viewHome.ariaLabel = t("ui.home");
  viewWaiting.ariaLabel = t("home.wait");
  viewChat.ariaLabel = t("ui.chat");
}

localizeShell();

subscribe((topic) => {
  if (topic === "locale") {
    localizeShell();
    refreshSettingsLocale();
  }
  if (topic === "view") {
    syncViewVisibility();
  }
  homeCtrl.render(topic);
  if (store.meeting || topic === "locale") {
    chatCtrl.render(topic);
  }
});

/* ==================== Bootstrap & Refresh Recovery ==================== */
async function bootstrap() {
  syncViewVisibility();
  try {
    const [account, data] = await Promise.all([fetchAccount().catch(() => null), fetchBootstrap()]);
    store.user = account?.user || null;
    store.accountReady = true;
    emit("account");
    if (data.languages && Object.keys(data.languages).length > 0) {
      store.languages = data.languages;
    }
    if (data.profile) {
      await setProfile(data.profile);
    }

    const identity = store.user?.id || store.clientId;
    for (const key of [replayKey, liveKey]) {
      let saved;
      try { saved = JSON.parse(sessionStorage.getItem(key)); } catch {}
      if (saved?.user !== identity || !/^\d{9}$/.test(saved.code)) continue;
      const replay = key === replayKey;
      if (replay && !store.user) continue;
      // Older replay bookmarks predate continuations under the same public code.
      if (replay && saved.round_id == null) saved.round_id = 1;
      if (!Number.isSafeInteger(saved.round_id) || saved.round_id < 1) continue;
      try {
        const snapshot = await (replay ? getReplay(saved) : getMeeting(saved));
        if (snapshot.status === "ended" && store.user) enterMeeting(snapshot, { replay: true });
        else if (!replay && snapshot.status !== "ended") enterMeeting(snapshot);
        else leaveToHome();
      } catch (err) {
        if (err.status === 403 || err.status === 404) {
          try { sessionStorage.removeItem(key); } catch {}
        }
        showToast(err.message, "error");
      }
      return;
    }
    if (data.active_meeting?.code) {
      try {
        const snapshot = await getMeeting(data.active_meeting);
        if (snapshot && snapshot.status !== "ended") {
          enterMeeting(snapshot);
          return;
        }
      } catch {
        // Meeting expired or no longer active; fall back cleanly to Home
      }
    }

    setView("home");
    homeCtrl.render();
  } catch (err) {
    store.accountReady = true;
    emit("account");
    console.error("[Yipact bootstrap failed]", err);
    showToast(err.message || t("error.network"), "error", 5000);
  }
}

let checkingIdentity = false;
async function recheckIdentity() {
  if (!store.accountReady || document.hidden || reloading || checkingIdentity) return;
  checkingIdentity = true;
  try {
    const account = await fetchAccount();
    if ((account.user?.id || null) !== (store.user?.id || null)) reloadIdentity();
  } catch { /* An unavailable service is retried on focus. */ }
  finally { checkingIdentity = false; }
}
window.addEventListener("storage", event => { if (event.key === identityKey) reloadIdentity(); });
window.addEventListener("yipact-session-expired", () => reloadIdentity());
window.addEventListener("focus", recheckIdentity);
document.addEventListener("visibilitychange", recheckIdentity);
setInterval(() => { if (store.user) recheckIdentity(); }, 60000);
window.addEventListener("pagehide", event => { if (event.persisted) document.body.hidden = true; });
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });

window.addEventListener("beforeunload", () => {
  socket.disconnect();
});

bootstrap();
