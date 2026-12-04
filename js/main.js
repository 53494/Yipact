/**
 * 译拍即合 Yipact — Application Bootstrap, WebSocket Orchestrator & Router
 */

import { fetchBootstrap, getMeeting, SessionSocket } from "./api.js";
import { loadLocale, setLocale, t } from "./i18n.js";
import { el } from "./icons.js";
import {
  addDocumentToMeeting,
  emit,
  initTheme,
  removeDocumentFromMeeting,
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
    switch (type) {
      case "pong":
        break;

      case "session.snapshot": {
        const snapshot = payload?.meeting || payload;
        if (!snapshot?.code) break;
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
          getMeeting(store.meeting.code)
            .then((snap) => {
              if (store.meeting?.code === snap?.code) setMeeting(snap);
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
function enterMeeting(snapshot) {
  if (!snapshot?.code) return;
  const isSameMeeting = store.meeting?.code === snapshot.code;
  if (!isSameMeeting) {
    chatCtrl.resetSessionUi();
  }
  setMeeting(snapshot);
  if (snapshot.status === "waiting") {
    setView("waiting");
  } else {
    setView("chat");
    setTimeout(() => chatCtrl.focusComposer(), 240);
  }
  socket.connect(snapshot.code);
}

function leaveToHome() {
  socket.disconnect();
  chatCtrl.resetSessionUi();
  closeSettingsModal();
  setMeeting(null);
  setView("home");
}

/* ==================== Initialize Controllers ==================== */
const homeCtrl = createHomeController({
  homeEl: viewHome,
  waitingEl: viewWaiting,
  openSettings,
  onEnterMeeting: enterMeeting,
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
    const data = await fetchBootstrap();
    if (data.languages && Object.keys(data.languages).length > 0) {
      store.languages = data.languages;
    }
    if (data.profile) {
      await setProfile(data.profile);
    }

    // Automatic refresh recovery: restore Waiting Room or Active Chat seamlessly!
    if (data.active_meeting?.code) {
      try {
        const snapshot = await getMeeting(data.active_meeting.code);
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
    console.error("[Yipact bootstrap failed]", err);
    showToast(err.message || t("error.network"), "error", 5000);
  }
}

window.addEventListener("beforeunload", () => {
  socket.disconnect();
});

bootstrap();
