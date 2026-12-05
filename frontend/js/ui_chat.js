/**
 * 译拍即合 Yipact v2 — 60% / 40% Split Conversation Workspace
 *
 * Left 60%: Telegram-inspired bilingual chat stream + 3-kind segment rendering
 *           (term=bold+hover tooltip, phrase=dashed underline+click card,
 *           doc_ref=yellow highlight+doc refs) + text-selection t("chat.ask").
 * Right 40%: Top toolbar (code, docs, standalone language, settings, leave),
 *            Top half "备注" Insights panel (hover-linked to left bubbles +
 *            clickable suggested questions -> auto-ask Private AI),
 *            Bottom half "备忘录" Zhihu-style real-time Markdown editor.
 */

import {
  closeSideChat,
  deleteDocument,
  leaveMeeting,
  localizeError,
  openSideChat,
  retrySessionMessage,
  sendSessionMessage,
  sendSideMessage,
  uploadDocument,
} from "./api.js";
import { createLocaleBindings, currentLocale, t } from "./i18n.js";
import { el, icon } from "./icons.js";
import {
  addDocumentToMeeting,
  copyToClipboard,
  formatMeetingCode,
  formatTime,
  langGlyph,
  langLabel,
  normalizeInsights,
  normalizeSegmentKind,
  removeDocumentFromMeeting,
  sameMeetingRound,
  setActiveInsightMessageId,
  store,
  upsertMessage,
} from "./state.js";
import { buildDocumentCard } from "./ui_home.js";
import { closeLanguagePopover, createLanguageButton } from "./ui_language.js";
import { createMemoController } from "./ui_memo.js";
import { createRightTabs } from "./ui_right_tabs.js";
import { workspaceSplitter } from "./workspace_splitter.js";

const ACCEPTED_EXTS = ".txt,.md,.csv,.json,.docx,.pdf";

function generateRequestId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function normalizeRef(ref) {
  if (!ref) return null;
  if (typeof ref === "string") {
    return { filename: ref, excerpt: "" };
  }
  return {
    ...ref,
    doc_id: ref.doc_id || ref.id || "",
    filename: ref.filename || ref.doc_name || ref.source || ref.title || "",
    chunk_id: ref.chunk_id || "",
    excerpt: ref.excerpt || ref.snippet || ref.content || ref.text || "",
  };
}

function buildRefList(refs, openDocumentRef, labels) {
  const list = el("div", "ref-list");
  for (const raw of refs) {
    const ref = normalizeRef(raw);
    if (!ref) continue;
    const item = el("div", "ref-item");
    const toggle = el("button", "ref-pill-toggle");
    toggle.type = "button";

    const left = el("span", "ref-pill-left");
    const name = ref.filename ? el("span", "ref-pill-name", ref.filename)
      : labels.node("span", "ref-pill-name", "chat.document");
    left.append(icon("fileText"), name);
    labels.attrs(toggle, () => t("chat.sourceFile", { name: ref.filename || t("chat.document") }), "title");
    toggle.append(left, labels.node("span", "ref-jump-label", "chat.source"));
    toggle.addEventListener("click", () => openDocumentRef(ref));
    item.append(toggle);

    if (ref.excerpt) {
      toggle.setAttribute("aria-expanded", "false");
      const excerpt = el("div", "ref-excerpt", ref.excerpt);
      excerpt.hidden = true;
      toggle.addEventListener("click", () => {
        excerpt.hidden = !excerpt.hidden;
        toggle.setAttribute("aria-expanded", String(!excerpt.hidden));
      });
      item.append(excerpt);
    }
    list.append(item);
  }
  return list;
}

export function createChatController({
  chatEl,
  openSettings,
  onLeaveToHome,
  showToast,
}) {
  const labels = createLocaleBindings();
  const messageLabels = createLocaleBindings();
  const noteLabels = createLocaleBindings();
  const sideLabels = createLocaleBindings();
  const tooltipLabels = createLocaleBindings();
  let renderedLocale = null;

  // Persistent UI expansion state across re-renders
  const expandedOriginal = new Set(); // messageId
  const expandedRefs = new Set(); // messageId
  const expandedAnnotation = new Map(); // messageId -> segmentIndex
  const seenMessageIds = new Set();
  const retryingIds = new Set();

  // DOM lookup maps for smooth 60fps hover linkage without re-rendering
  const msgRowMap = new Map(); // messageId -> HTMLElement
  const insightCardMap = new Map(); // messageId -> HTMLElement

  let selectionTarget = null;
  let sideSession = null; // { code, id, waiting, target }
  let activeDrawer = null; // null | "side" | "docs"
  let userNearBottom = true;
  let copyTimer = null;

  // Floating Term Tooltip state
  let termTooltipEl = null;
  let termHideTimer = null;
  let activeTermAnchor = null;
  let termPinned = false;

  /* ==================== Mobile Tab Bar (< 960px) ==================== */
  chatEl.dataset.mobileTab = "chat";
  const mobileTabsBar = el("div", "chat-mobile-tabs");
  const mobileSeg = el("div", "segmented-control");
  const mobileTabDefs = [
    { key: "chat", label: "chat.chat" },
    { key: "insights", label: "chat.insightsDocs" },
    { key: "memo", label: "memo.title" },
  ];
  const mobileTabBtns = {};
  for (const def of mobileTabDefs) {
    const btn = labels.node("button", "segmented-option" + (def.key === "chat" ? " is-active" : ""), def.label);
    btn.type = "button";
    btn.onclick = () => setMobileTab(def.key);
    mobileTabBtns[def.key] = btn;
    mobileSeg.append(btn);
  }
  mobileTabsBar.append(mobileSeg);

  function setMobileTab(tabKey) {
    chatEl.dataset.mobileTab = tabKey;
    for (const [k, btn] of Object.entries(mobileTabBtns)) {
      btn.classList.toggle("is-active", k === tabKey);
    }
  }

  /* ==================== 60% / 40% Split Container ==================== */
  const split = el("div", "chat-split");

  /* ==================== LEFT 60%: Conversation Pane ==================== */
  const leftPane = el("section", "chat-left-pane");
  labels.attrs(leftPane, "chat.conversation", "aria-label");

  // Left Top Header
  const leftHeader = el("header", "chat-left-header");
  const headerLeft = el("div", "chat-header-left");

  const peerAvatar = el("div", "peer-avatar");
  const peerGlyphEl = el("span", "", "Aa");
  const peerDotEl = el("span", "peer-avatar-dot");
  peerAvatar.append(peerGlyphEl, peerDotEl);

  const peerMeta = el("div", "peer-meta");
  const peerTitleRow = el("div", "peer-title-row");
  const peerNameEl = el("span", "peer-name");
  const meetingTitleEl = el("span", "meeting-title-chip");
  peerTitleRow.append(peerNameEl, meetingTitleEl);

  const peerSubRow = el("div", "peer-sub-row");
  const langPairEl = el("span", "lang-pair-badge");
  peerSubRow.append(langPairEl);

  peerMeta.append(peerTitleRow, peerSubRow);
  headerLeft.append(peerAvatar, peerMeta);

  // Compact utility controls shown ONLY on narrow screens (< 960px)
  const mobileQuickActions = el("div", "mobile-quick-actions");
  const mobileLangSwitcher = createLanguageButton({ showToast, compact: true });
  const mobileDocsBtn = el("button", "btn-icon");
  mobileDocsBtn.type = "button";
  labels.attrs(mobileDocsBtn, "chat.document", "title", "aria-label");
  mobileDocsBtn.append(icon("fileText"));
  mobileDocsBtn.onclick = () => openDrawer("docs");

  const mobileSettingsBtn = el("button", "btn-icon");
  mobileSettingsBtn.type = "button";
  labels.attrs(mobileSettingsBtn, "chat.settings", "title", "aria-label");
  mobileSettingsBtn.append(icon("settings"));
  mobileSettingsBtn.onclick = () => openSettings({ level: 1 });

  const mobileLeaveBtn = el("button", "btn-icon");
  mobileLeaveBtn.type = "button";
  labels.attrs(mobileLeaveBtn, "chat.leave", "title", "aria-label");
  mobileLeaveBtn.style.color = "var(--g-red)";
  mobileLeaveBtn.append(icon("logOut"));
  mobileLeaveBtn.onclick = () => leaveBtn.click();

  mobileQuickActions.append(
    mobileLangSwitcher.element,
    mobileDocsBtn,
    mobileSettingsBtn,
    mobileLeaveBtn,
  );

  leftHeader.append(headerLeft, mobileQuickActions);

  // Reconnect / Ended Banner
  const banner = el("div", "chat-banner");
  banner.hidden = true;

  // Message Stream
  const streamWrap = el("div", "chat-stream-wrap");
  const stream = el("div", "chat-stream");
  stream.setAttribute("role", "log");
  stream.setAttribute("aria-live", "polite");
  streamWrap.append(stream);

  const scrollBottomBtn = el("button", "scroll-bottom-btn");
  scrollBottomBtn.type = "button";
  scrollBottomBtn.hidden = true;
  scrollBottomBtn.append(icon("arrowDown"), labels.node("span", "", "chat.bottom"));
  scrollBottomBtn.onclick = () => {
    scrollToBottom(true);
    scrollBottomBtn.hidden = true;
  };

  streamWrap.addEventListener("scroll", () => {
    const dist =
      streamWrap.scrollHeight - streamWrap.scrollTop - streamWrap.clientHeight;
    userNearBottom = dist < 90;
    if (userNearBottom) scrollBottomBtn.hidden = true;
    if (selectionTarget) updateTextSelection();
    hideTermTooltip(true);
  });

  // Telegram-Style Floating Pill Composer
  const composerWrap = el("div", "chat-composer-wrap");
  const composerForm = el("form", "composer-form");

  const composerLangTag = el("button", "composer-lang-tag");
  composerLangTag.type = "button";
  labels.attrs(composerLangTag, "chat.language", "title");
  composerLangTag.onclick = () => {
    if (window.innerWidth < 960) {
      mobileLangSwitcher.element.click();
    } else {
      rightLangSwitcher.element.click();
    }
  };

  const composerInput = el("textarea", "composer-input");
  composerInput.rows = 1;
  composerInput.dir = "auto";
  labels.attrs(composerInput, "chat.message", "aria-label");

  const composerSendBtn = el("button", "composer-send-btn");
  composerSendBtn.type = "submit";
  composerSendBtn.disabled = true;
  labels.attrs(composerSendBtn, "chat.send", "title", "aria-label");
  composerSendBtn.append(icon("send"));

  composerForm.append(composerLangTag, composerInput, composerSendBtn);
  composerWrap.append(composerForm);

  leftPane.append(leftHeader, banner, streamWrap, scrollBottomBtn, composerWrap);

  /* ==================== RIGHT 40%: Toolbar + Insights + Memo ==================== */
  const rightPane = el("aside", "chat-right-pane");
  labels.attrs(rightPane, "chat.workspace", "aria-label");

  // Right Top Toolbar (Code, Docs, Standalone Language, Settings, Leave)
  const rightHeader = el("header", "chat-right-header");

  const codePillBtn = el("button", "code-pill-btn");
  codePillBtn.type = "button";
  labels.attrs(codePillBtn, "chat.copyCode", "title");
  const codePillText = el("span", "", "000-000-000");
  codePillBtn.append(icon("copy"), codePillText);
  codePillBtn.onclick = async () => {
    const formatted = store.meeting?.formatted_code || "";
    if (!formatted) return;
    const ok = await copyToClipboard(formatted);
    if (ok) {
      codePillBtn.classList.add("is-copied");
      codePillText.textContent = t("chat.copied");
      codePillBtn.replaceChildren(icon("check"), codePillText);
      showToast?.(t("chat.codeCopied"), "success");
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        codePillBtn.classList.remove("is-copied");
        codePillText.textContent = store.meeting?.formatted_code || formatted;
        codePillBtn.replaceChildren(icon("copy"), codePillText);
      }, 2000);
    }
  };

  const docsBtn = el("button", "header-docs-btn");
  docsBtn.type = "button";
  labels.attrs(docsBtn, "chat.manageFiles", "title");
  labels.attrs(docsBtn, "chat.document", "aria-label");
  const docsBadge = el("span", "docs-count-badge is-zero", "0");
  docsBtn.append(
    icon("fileText"),
    labels.node("span", "header-docs-label", "chat.document"),
    docsBadge,
  );
  docsBtn.onclick = () => openDrawer("docs");

  const rightLangSwitcher = createLanguageButton({ showToast, compact: true });

  const settingsBtn = el("button", "btn-icon");
  settingsBtn.type = "button";
  labels.attrs(settingsBtn, "chat.settings", "title", "aria-label");
  settingsBtn.append(icon("settings"));
  settingsBtn.onclick = () => openSettings({ level: 1 });

  const leaveBtn = el("button", "btn-icon");
  leaveBtn.type = "button";
  labels.attrs(leaveBtn, "chat.leave", "title", "aria-label");
  leaveBtn.style.color = "var(--g-red)";
  leaveBtn.append(icon("logOut"));
  leaveBtn.onclick = async () => {
    const meeting = store.meeting;
    const code = meeting?.code;
    leaveBtn.disabled = true;
    if (!store.replay) store.leavingCode = code;
    await memoCtrl.flushSave().catch(() => {});
    if (!code || store.replay) {
      leaveBtn.disabled = false;
      onLeaveToHome?.();
      return;
    }
    try {
      await leaveMeeting(meeting);
    } catch {
      // Allow clean local exit even if already ended server-side
    } finally {
      leaveBtn.disabled = false;
      closeAllDrawers();
      closeLanguagePopover();
      hideSelectionPill();
      hideTermTooltip(true);
      onLeaveToHome?.();
      showToast?.(t("chat.leftToast"), "info");
    }
  };

  rightHeader.append(
    codePillBtn,
    docsBtn,
    rightLangSwitcher.element,
    settingsBtn,
    leaveBtn,
  );

  // Right Split Body: Top 50% Insights + Bottom 50% Memo
  const rightBody = el("div", "chat-right-body");

  // Top Half: Insights / 备注 Panel
  const insightsPane = el("section", "insights-pane");
  labels.attrs(insightsPane, "chat.insightsDocs", "aria-label");
  const insightsCountBadge = el("span", "insights-count", "0");
  insightsCountBadge.hidden = true;
  const insightsList = el("div", "insights-list");
  const rightTabs = createRightTabs({
    pane: insightsPane,
    notesPanel: insightsList,
    notesBadge: insightsCountBadge,
    onOpenDocuments: () => openDrawer("docs"),
    onRevealWorkspace: () => {
      if (window.innerWidth < 960) setMobileTab("insights");
    },
    onShowNotes: () => syncActiveInsightHighlight({ scrollRight: true }),
    onUnavailable: () => showToast?.(t("chat.fileMissing"), "info"),
  });

  // Bottom Half: Zhihu-Style Real-Time Markdown Memo Panel
  const memoPaneEl = el("section", "memo-pane");
  labels.attrs(memoPaneEl, "memo.personal", "aria-label");
  const memoCtrl = createMemoController({
    container: memoPaneEl,
    showToast,
  });

  insightsPane.id = "meeting-insights";
  leftPane.id = "meeting-conversation";
  const notesSplitter = workspaceSplitter(rightBody, insightsPane, "top");
  rightBody.append(insightsPane, notesSplitter, memoPaneEl);
  rightPane.append(rightHeader, rightBody);

  const chatSplitter = workspaceSplitter(split, leftPane, "left");
  split.append(leftPane, chatSplitter, rightPane);
  chatEl.replaceChildren(mobileTabsBar, split);

  /* ==================== Floating Term Tooltip (kind="term") ==================== */
  function hideTermTooltip(immediate = false) {
    clearTimeout(termHideTimer);
    const doRemove = () => {
      tooltipLabels.clear();
      if (activeTermAnchor) {
        activeTermAnchor.classList.remove("is-active");
        activeTermAnchor = null;
      }
      if (termTooltipEl) {
        termTooltipEl.remove();
        termTooltipEl = null;
      }
      termPinned = false;
    };
    if (immediate) {
      doRemove();
    } else {
      termHideTimer = setTimeout(doRemove, 140);
    }
  }

  function showTermTooltip(anchorEl, { msg, seg, start, pinned = false }) {
    clearTimeout(termHideTimer);
    if (termTooltipEl && activeTermAnchor === anchorEl) {
      if (pinned) termPinned = true;
      return;
    }
    hideTermTooltip(true);

    const tip = el("div", "term-tooltip");
    tip.setAttribute("role", "tooltip");

    const head = el("div", "term-tooltip-head");
    const badge = el("span", "term-tooltip-badge");
    badge.append(icon("bookOpen"), tooltipLabels.node("span", "", "chat.term"));
    const word = el("span", "term-tooltip-word", seg.text);
    head.append(badge, word);

    const body = el("p", "term-tooltip-body", seg.note || "");
    body.dir = "auto";

    const foot = el("div", "term-tooltip-foot");
    const askBtn = el("button", "btn btn-tonal btn-xs");
    askBtn.type = "button";
    askBtn.append(icon("sparkles"), tooltipLabels.node("span", "", "chat.ask"));
    askBtn.onclick = (e) => {
      e.stopPropagation();
      hideTermTooltip(true);
      openPrivateSideChat({
        message_id: msg.id,
        view: "translation",
        selection: seg.text,
        selection_start: start,
      });
    };
    foot.append(askBtn);

    tip.append(head, body, foot);
    tip.onmouseenter = () => clearTimeout(termHideTimer);
    tip.onmouseleave = () => {
      if (!termPinned) hideTermTooltip(false);
    };

    document.body.append(tip);
    termTooltipEl = tip;
    activeTermAnchor = anchorEl;
    termPinned = pinned;
    anchorEl.classList.add("is-active");

    const r = anchorEl.getBoundingClientRect();
    const tw = tip.offsetWidth || 280;
    const th = tip.offsetHeight || 110;
    const left = Math.max(
      12,
      Math.min(window.innerWidth - tw - 12, r.left + r.width / 2 - tw / 2),
    );
    let top = r.top - th - 8;
    if (top < 66) top = r.bottom + 8;
    top = Math.max(12, Math.min(window.innerHeight - th - 12, top));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  document.addEventListener("pointerdown", (e) => {
    if (
      termTooltipEl &&
      !termTooltipEl.contains(e.target) &&
      !activeTermAnchor?.contains(e.target)
    ) {
      hideTermTooltip(true);
    }
  });

  /* ==================== Floating Ask AI Pill ==================== */
  const askPill = el("button", "ask-ai-pill");
  askPill.type = "button";
  askPill.hidden = true;
  askPill.append(icon("sparkles"), labels.node("span", "", "chat.ask"));
  askPill.onpointerdown = (e) => e.preventDefault();
  askPill.onclick = () => {
    if (selectionTarget) {
      const target = { ...selectionTarget };
      openPrivateSideChat(target);
    }
  };
  document.body.append(askPill);

  /* ==================== Slide-Over Scrim & Drawers ==================== */
  const drawerScrim = el("div", "drawer-scrim");
  drawerScrim.onclick = () => closeAllDrawers();
  document.body.append(drawerScrim);

  // Drawer A: Private AI Side-Chat
  const sideDrawer = el("aside", "slide-drawer");
  sideDrawer.inert = true;
  labels.attrs(sideDrawer, "chat.followUp", "aria-label");

  const sideHead = el("div", "drawer-header");
  const sideTitleWrap = el("div", "drawer-title-wrap");
  const sideTitle = el("h3", "drawer-title");
  sideTitle.append(icon("sparkles"), labels.node("span", "", "chat.followUp"));
  const privateBadge = el("div", "private-badge");
  privateBadge.append(icon("lock"), labels.node("span", "", "chat.private"));
  sideTitleWrap.append(sideTitle, privateBadge);

  const sideCloseBtn = el("button", "btn-icon");
  sideCloseBtn.type = "button";
  labels.attrs(sideCloseBtn, "chat.closeFollowUp", "aria-label");
  sideCloseBtn.append(icon("x"));
  sideCloseBtn.onclick = () => closeAllDrawers();
  sideHead.append(sideTitleWrap, sideCloseBtn);

  const sideQuoteBox = el("div", "side-quote-box");
  sideQuoteBox.append(labels.node("div", "side-quote-label", "chat.passage"));
  const sideQuoteText = el("div");
  sideQuoteText.dir = "auto";
  sideQuoteBox.append(sideQuoteText);

  const sideLog = el("div", "side-log");

  const sideForm = el("form", "side-composer");
  const sideInput = el("textarea", "side-input");
  sideInput.rows = 1;
  sideInput.dir = "auto";
  labels.attrs(sideInput, "chat.followUp", "aria-label");
  labels.attrs(sideInput, "chat.followPlaceholder", "placeholder");
  const sideSendBtn = el("button", "side-send-btn");
  sideSendBtn.type = "submit";
  sideSendBtn.disabled = true;
  labels.attrs(sideSendBtn, "chat.sendFollowUp", "aria-label");
  sideSendBtn.append(icon("send"));
  sideForm.append(sideInput, sideSendBtn);

  sideDrawer.append(sideHead, sideQuoteBox, sideLog, sideForm);
  document.body.append(sideDrawer);

  // Drawer B: Meeting Documents Drawer
  const docsDrawer = el("aside", "slide-drawer");
  docsDrawer.inert = true;
  labels.attrs(docsDrawer, "chat.document", "aria-label");

  const docsHead = el("div", "drawer-header");
  const docsTitleWrap = el("div", "drawer-title-wrap");
  const docsTitle = el("h3", "drawer-title");
  docsTitle.append(icon("fileText"), labels.node("span", "", "chat.document"));
  docsTitleWrap.append(
    docsTitle,
    labels.node("div", "field-hint", "chat.filesHint"),
  );
  const docsCloseBtn = el("button", "btn-icon");
  docsCloseBtn.type = "button";
  labels.attrs(docsCloseBtn, "chat.closeFiles", "aria-label");
  docsCloseBtn.append(icon("x"));
  docsCloseBtn.onclick = () => closeAllDrawers();
  docsHead.append(docsTitleWrap, docsCloseBtn);

  const docsBody = el("div", "drawer-body");

  const drawerDropzone = el("div", "dropzone");
  drawerDropzone.setAttribute("role", "button");
  drawerDropzone.tabIndex = 0;
  const ddzIcon = el("div", "dropzone-icon");
  ddzIcon.append(icon("upload"));
  const ddzTitle = el("div", "dropzone-title");
  ddzTitle.append(
    labels.node("span", "dropzone-instruction", "chat.drop"),
    document.createTextNode(" "),
    labels.node("span", "", "chat.choose"),
  );
  drawerDropzone.append(
    ddzIcon,
    ddzTitle,
    el("div", "dropzone-sub", "TXT · MD · CSV · JSON · DOCX · PDF"),
  );

  const drawerFileInput = el("input");
  drawerFileInput.type = "file";
  drawerFileInput.accept = ACCEPTED_EXTS;
  drawerFileInput.multiple = true;
  drawerFileInput.hidden = true;

  const drawerDocsList = el("div", "doc-list");
  const drawerUploads = new Set();

  async function uploadDrawerFiles(fileList) {
    const files = Array.from(fileList || []);
    const meeting = store.meeting;
    if (!files.length || !meeting) return;
    for (const file of files) {
      if (!sameMeetingRound(store.meeting, meeting)) return;
      const entry = { filename: file.name, size_bytes: file.size };
      drawerUploads.add(entry);
      renderDocsDrawer();
      try {
        const doc = await uploadDocument(file, meeting);
        if (!sameMeetingRound(store.meeting, meeting)) return;
        addDocumentToMeeting(doc);
        showToast?.(t("chat.fileAdded", { name: doc.filename }), "success");
      } catch (err) {
        if (sameMeetingRound(store.meeting, meeting)) {
          showToast?.(err.message || t("chat.uploadFailed", { name: file.name }), "error");
        }
      } finally {
        drawerUploads.delete(entry);
        if (activeDrawer === "docs" && sameMeetingRound(store.meeting, meeting)) renderDocsDrawer();
      }
    }
  }

  drawerDropzone.onclick = () => drawerFileInput.click();
  drawerDropzone.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      drawerFileInput.click();
    }
  };
  drawerFileInput.onchange = () => {
    uploadDrawerFiles(drawerFileInput.files);
    drawerFileInput.value = "";
  };
  drawerDropzone.ondragover = (e) => {
    e.preventDefault();
    drawerDropzone.classList.add("is-dragover");
  };
  drawerDropzone.ondragleave = () => drawerDropzone.classList.remove("is-dragover");
  drawerDropzone.ondrop = (e) => {
    e.preventDefault();
    drawerDropzone.classList.remove("is-dragover");
    uploadDrawerFiles(e.dataTransfer?.files);
  };

  docsBody.append(drawerDropzone, drawerFileInput, drawerDocsList);
  docsDrawer.append(docsHead, docsBody);
  document.body.append(docsDrawer);

  /* ==================== Drawer Management ==================== */
  function openDrawer(type) {
    hideTermTooltip(true);
    if (activeDrawer === "side" && type !== "side") {
      teardownSideSession();
    }
    activeDrawer = type;
    sideDrawer.inert = type !== "side";
    docsDrawer.inert = type !== "docs";
    drawerScrim.classList.add("is-open");
    sideDrawer.classList.toggle("is-open", type === "side");
    docsDrawer.classList.toggle("is-open", type === "docs");
    if (type === "docs") {
      renderDocsDrawer();
    }
  }

  function teardownSideSession() {
    const prev = sideSession;
    sideSession = null;
    if (prev?.id && prev?.meeting) {
      closeSideChat(prev.meeting, prev.id).catch(() => {});
    }
    sideLabels.clear();
    sideLog.replaceChildren();
    sideInput.value = "";
    sideInput.style.height = "";
    paintSideComposer();
  }

  function closeAllDrawers() {
    if (activeDrawer === "side") {
      teardownSideSession();
    }
    activeDrawer = null;
    sideDrawer.inert = true;
    docsDrawer.inert = true;
    drawerScrim.classList.remove("is-open");
    sideDrawer.classList.remove("is-open");
    docsDrawer.classList.remove("is-open");
  }

  /* ==================== Composer Logic (IME Safe) ==================== */
  function resizeTextarea(ta, maxH) {
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, maxH) + "px";
  }

  function paintComposer() {
    const ended = store.replay || store.meeting?.status === "ended" || !!store.meetingEndedReason;
    composerInput.disabled = ended;
    composerSendBtn.disabled = ended || !composerInput.value.trim();
  }

  composerInput.oninput = () => {
    resizeTextarea(composerInput, 132);
    paintComposer();
  };

  composerInput.onkeydown = (e) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      e.keyCode !== 229
    ) {
      e.preventDefault();
      if (!composerSendBtn.disabled) {
        composerForm.requestSubmit();
      }
    }
  };

  composerForm.onsubmit = async (e) => {
    e.preventDefault();
    const meeting = store.meeting;
    const text = composerInput.value.trim();
    if (!meeting || !text || store.replay || meeting.status === "ended") return;

    const request_id = generateRequestId();
    composerInput.value = "";
    composerInput.style.height = "";
    paintComposer();

    store.pendingMessages.set(request_id, {
      id: `local-${request_id}`,
      request_id,
      is_mine: true,
      original: text,
      source_lang: meeting.me?.language || store.profile.language,
      target_lang: meeting.peer?.language || "",
      translation_status: "translating",
      created_at: new Date().toISOString(),
    });
    renderMessages({ forceScroll: true });

    try {
      const res = await sendSessionMessage(meeting, { text, request_id });
      if (!sameMeetingRound(store.meeting, meeting)) return;
      const confirmed = res?.message || res;
      if (confirmed && (confirmed.id || confirmed.original)) {
        upsertMessage(confirmed);
      } else {
        store.pendingMessages.delete(request_id);
        renderMessages();
      }
    } catch (err) {
      if (!sameMeetingRound(store.meeting, meeting)) return;
      store.pendingMessages.delete(request_id);
      composerInput.value = text;
      resizeTextarea(composerInput, 132);
      paintComposer();
      renderMessages();
      showToast?.(err.message || t("chat.sendFailed"), "error");
    }
  };

  /* ==================== Private Side-Chat Logic ==================== */
  function paintSideComposer() {
    const ready = !!sideSession?.id && !sideSession.waiting;
    sideInput.disabled = !ready;
    sideSendBtn.disabled = !ready || !sideInput.value.trim();
  }

  function appendSideMsg(text, role = "ai", fallbackKey = "chat.analyzed") {
    const msg = el("div", `side-msg is-${role}`);
    msg.append(text || sideLabels.node("span", "", fallbackKey));
    msg.dir = "auto";
    sideLog.append(msg);
    sideLog.scrollTop = sideLog.scrollHeight;
    return msg;
  }

  function appendSideThinking(label = "chat.analyzing") {
    const box = el("div", "side-msg is-ai");
    const row = el("div", "translating-label");
    const dots = el("span", "typing-dots");
    dots.append(el("i"), el("i"), el("i"), el("i"));
    row.append(dots, sideLabels.node("span", "", label));
    box.append(row);
    sideLog.append(box);
    sideLog.scrollTop = sideLog.scrollHeight;
    return box;
  }

  async function openPrivateSideChat(target, autoQuestion = "") {
    const meeting = store.meeting;
    if (!meeting) return;

    hideSelectionPill();
    hideTermTooltip(true);
    window.getSelection()?.removeAllRanges();
    teardownSideSession();

    const session = {
      meeting,
      id: null,
      waiting: true,
      target,
    };
    sideSession = session;
    sideQuoteText.textContent = target.selection;
    openDrawer("side");
    paintSideComposer();

    if (autoQuestion) {
      appendSideMsg(autoQuestion, "user");
    }

    const thinking = appendSideThinking(
      autoQuestion ? "chat.thinking" : "chat.analyzing",
    );

    try {
      const res = await openSideChat(meeting, {
        message_id: target.message_id,
        view: target.view,
        selection: target.selection,
        selection_start: target.selection_start,
      });

      const returnedId = res.side_id || res.id;
      if (sideSession !== session) {
        if (returnedId) closeSideChat(meeting, returnedId).catch(() => {});
        return;
      }
      session.id = returnedId;

      if (autoQuestion && returnedId) {
        // Immediately follow up with the clicked recommended question!
        const followRes = await sendSideMessage(meeting, returnedId, {
          text: autoQuestion,
        });
        if (sideSession !== session) return;
        thinking.remove();
        appendSideMsg(followRes.reply || res.reply, "ai");
      } else {
        thinking.remove();
        appendSideMsg(res.reply, "ai");
      }
    } catch (err) {
      if (sideSession !== session) return;
      thinking.remove();
      const errNode = appendSideMsg(
        null,
        "error",
        () => localizeError(err.detail, err.status, "chat.askFailed"),
      );
      const actions = el("div", "side-msg-actions");
      const retryBtn = sideLabels.node("button", "btn btn-secondary btn-sm", "chat.retry");
      retryBtn.type = "button";
      retryBtn.onclick = () => openPrivateSideChat(target, autoQuestion);

      const cfgBtn = sideLabels.node("button", "btn btn-tonal btn-sm", "chat.model");
      cfgBtn.type = "button";
      cfgBtn.onclick = () =>
        openSettings({
          level: 2,
          hint: t("chat.modelHint"),
        });

      actions.append(retryBtn, cfgBtn);
      errNode.append(actions);
    } finally {
      if (sideSession === session) {
        session.waiting = false;
        paintSideComposer();
        if (session.id) sideInput.focus();
      }
    }
  }

  function openRecommendedQuestion(msg, questionText) {
    const fullTranslation = String(msg.translation || "");
    const trimmed = fullTranslation.trim();
    const useView = trimmed ? "translation" : "original";
    const fullText = useView === "translation" ? fullTranslation : String(msg.original || "");
    const selection = fullText.trim();
    if (!selection) return;

    const rawIdx = fullText.indexOf(selection);
    const selection_start =
      rawIdx > 0 ? Array.from(fullText.slice(0, rawIdx)).length : 0;

    openPrivateSideChat(
      {
        message_id: msg.id,
        view: useView,
        selection,
        selection_start,
      },
      questionText,
    );
  }

  sideInput.oninput = () => {
    resizeTextarea(sideInput, 110);
    paintSideComposer();
  };

  sideInput.onkeydown = (e) => {
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing &&
      e.keyCode !== 229
    ) {
      e.preventDefault();
      if (!sideSendBtn.disabled) sideForm.requestSubmit();
    }
  };

  sideForm.onsubmit = async (e) => {
    e.preventDefault();
    const session = sideSession;
    const text = sideInput.value.trim();
    if (!session?.id || session.waiting || !text) return;

    session.waiting = true;
    sideInput.value = "";
    sideInput.style.height = "";
    paintSideComposer();

    const userNode = appendSideMsg(text, "user");
    const thinking = appendSideThinking("chat.thinking");

    try {
      const res = await sendSideMessage(session.meeting, session.id, { text });
      if (sideSession !== session) return;
      thinking.remove();
      appendSideMsg(res.reply || "", "ai");
    } catch (err) {
      if (sideSession !== session) return;
      thinking.remove();
      userNode.remove();
      sideInput.value = text;
      resizeTextarea(sideInput, 110);
      appendSideMsg(null, "error", () => localizeError(err.detail, err.status, "chat.askFailed"));
    } finally {
      if (sideSession === session) {
        session.waiting = false;
        paintSideComposer();
        sideInput.focus();
      }
    }
  };

  /* ==================== Text Selection -> Floating Ask AI ==================== */
  function hideSelectionPill() {
    selectionTarget = null;
    askPill.hidden = true;
  }

  function updateTextSelection() {
    if (store.view !== "chat" || !store.meeting) {
      hideSelectionPill();
      return;
    }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) {
      hideSelectionPill();
      return;
    }

    const range = sel.getRangeAt(0);
    const getContainer = (node) =>
      (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(
        "[data-selectable-msg]",
      );

    const container = getContainer(range.startContainer);
    if (
      !container ||
      !container.dataset.messageId ||
      getContainer(range.endContainer) !== container
    ) {
      hideSelectionPill();
      return;
    }

    const raw = range.toString();
    const trimmed = raw.trim();
    if (!trimmed || Array.from(trimmed).length > 16000) {
      hideSelectionPill();
      return;
    }

    const rect = range.getBoundingClientRect();
    const wrapRect = streamWrap.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hideSelectionPill();
      return;
    }
    if (rect.bottom < wrapRect.top || rect.top > wrapRect.bottom) {
      hideSelectionPill();
      return;
    }

    const prefix = range.cloneRange();
    prefix.selectNodeContents(container);
    prefix.setEnd(range.startContainer, range.startOffset);
    const leading = raw.slice(0, raw.length - raw.trimStart().length);
    const selection_start = Array.from(prefix.toString() + leading).length;

    selectionTarget = {
      message_id: container.dataset.messageId,
      view: container.dataset.view || "translation",
      selection: trimmed,
      selection_start,
    };

    askPill.hidden = false;
    const pillW = askPill.offsetWidth || 98;
    const pillH = askPill.offsetHeight || 34;
    const idealLeft = rect.left + rect.width / 2 - pillW / 2;
    const clampedLeft = Math.max(10, Math.min(window.innerWidth - pillW - 10, idealLeft));
    let idealTop = rect.top - pillH - 8;
    if (idealTop < 68) idealTop = rect.bottom + 8;
    const clampedTop = Math.max(10, Math.min(window.innerHeight - pillH - 10, idealTop));

    askPill.style.left = `${clampedLeft}px`;
    askPill.style.top = `${clampedTop}px`;
  }

  document.addEventListener("selectionchange", updateTextSelection);
  window.addEventListener("resize", () => {
    if (selectionTarget) updateTextSelection();
    hideTermTooltip(true);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      hideSelectionPill();
      hideTermTooltip(true);
      if (activeDrawer) closeAllDrawers();
    }
  });

  /* ==================== Hover / Active Insight Linkage ==================== */
  function syncActiveInsightHighlight({ scrollRight = false, scrollLeft = false } = {}) {
    const activeId = store.activeInsightMessageId;

    for (const [id, row] of msgRowMap.entries()) {
      row.classList.toggle("is-insight-active", Boolean(activeId && id === activeId));
    }

    for (const [id, card] of insightCardMap.entries()) {
      const match = Boolean(activeId && id === activeId);
      card.classList.toggle("is-highlighted", match);
      if (match && scrollRight && !rightTabs.isReadingDocument()) {
        card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }

    if (activeId && scrollLeft) {
      const targetRow = msgRowMap.get(activeId);
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }

  /* ==================== Left Message DOM Builder ==================== */
  function buildMessageRow(msg) {
    const mine = Boolean(msg.is_mine);
    const msgId = msg.id || msg.request_id || "";
    const isFresh = msgId && !seenMessageIds.has(msgId);
    if (msgId) seenMessageIds.add(msgId);

    const insights = !mine && msg.translation_status === "ready"
      ? normalizeInsights(msg.insights)
      : null;

    const row = el(
      "div",
      `msg-row ${mine ? "is-mine" : "is-peer"}${isFresh ? " is-new" : ""}`,
    );
    if (msgId) {
      row.dataset.msgId = msgId;
      msgRowMap.set(msgId, row);
      if (store.activeInsightMessageId === msgId) {
        row.classList.add("is-insight-active");
      }
    }

    // Hover & click on left translated bubble smoothly syncs right Insights card!
    if (insights && msgId) {
      row.dataset.hasInsights = "1";
      row.addEventListener("mouseenter", () => {
        setActiveInsightMessageId(msgId);
        if (rightTabs.isReadingDocument()) {
          rightTabs.hintNotes();
        } else {
          syncActiveInsightHighlight({ scrollRight: true });
        }
      });
    }

    const bubble = el("div", "msg-bubble");
    const status = msg.translation_status || "ready";

    if (mine) {
      /* ---------- Outgoing Bubble ---------- */
      const content = el("div", "bubble-content", msg.original || "");
      content.dir = "auto";
      content.lang = msg.source_lang || store.profile.language;
      if (msg.id && !String(msg.id).startsWith("local-")) {
        content.dataset.selectableMsg = "1";
        content.dataset.messageId = msg.id;
        content.dataset.view = "original";
      }

      const footer = el("div", "bubble-footer");
      if (msg.created_at) {
        footer.append(messageLabels.node("time", "", () => formatTime(msg.created_at)));
      }

      const delivery = el("span", "delivery-status");
      if (status === "ready") {
        delivery.classList.add("is-delivered");
        messageLabels.attrs(delivery, "chat.delivered", "title");
        delivery.append(icon("checkDouble"));
      } else if (status === "failed") {
        delivery.classList.add("is-failed");
        messageLabels.attrs(delivery, () => localizeError(msg.translation_error || msg.error, 0, "chat.peerFailed"), "title");
        delivery.append(icon("alertCircle"), messageLabels.node("span", "", "chat.peerFailed"));
      } else {
        delivery.classList.add("is-sent");
        messageLabels.attrs(delivery, "chat.translating", "title");
        delivery.append(icon("check"), messageLabels.node("span", "", "chat.translating"));
      }
      footer.append(delivery);
      bubble.append(content, footer);
      row.append(bubble);
      return row;
    }

    /* ---------- Incoming Translating Skeleton ---------- */
    if (status === "pending" || status === "translating") {
      const skel = el("div", "translating-skeleton");
      const bar1 = el("div", "shimmer-bar");
      bar1.style.width = "88%";
      const bar2 = el("div", "shimmer-bar");
      bar2.style.width = "64%";
      const lbl = el("div", "translating-label");
      const dots = el("span", "typing-dots");
      dots.append(el("i"), el("i"), el("i"), el("i"));
      lbl.append(dots, messageLabels.node("span", "", "chat.translating"));
      skel.append(bar1, bar2, lbl);
      bubble.append(skel);
      row.append(bubble);
      return row;
    }

    /* ---------- Incoming Failed State ---------- */
    if (status === "failed") {
      const failBox = el("div", "translation-failed-box");
      const failBadge = el("div", "failed-badge");
      failBadge.append(icon("alertCircle"), messageLabels.node("span", "", "chat.translationFailed"));
      const failDetail = messageLabels.node(
        "div",
        "failed-detail",
        () => localizeError(msg.translation_error || msg.error, 0, "chat.modelHint"),
      );
      const actions = el("div", "failed-actions");

      const retryBtn = el("button", "btn btn-primary btn-sm");
      retryBtn.type = "button";
      const isRetrying = retryingIds.has(msg.id);
      retryBtn.disabled = isRetrying;
      retryBtn.append(
        icon("refresh"),
        messageLabels.node("span", "", isRetrying ? "chat.retrying" : "chat.retryTranslation"),
      );
      retryBtn.onclick = async () => {
        if (!store.meeting?.code || !msg.id || retryingIds.has(msg.id)) return;
        const meeting = store.meeting;
        retryingIds.add(msg.id);
        renderMessages();
        try {
          const res = await retrySessionMessage(meeting, msg.id);
          const updated = res?.message || res;
          if (sameMeetingRound(store.meeting, meeting) && updated?.id) upsertMessage(updated);
        } catch (err) {
          showToast?.(err.message || t("chat.translationFailed"), "error");
        } finally {
          retryingIds.delete(msg.id);
          renderMessages();
        }
      };

      const cfgBtn = messageLabels.node("button", "btn btn-secondary btn-sm", "chat.model");
      cfgBtn.type = "button";
      cfgBtn.onclick = () =>
        openSettings({
          level: 2,
          hint: t("chat.modelHint"),
        });

      actions.append(retryBtn, cfgBtn);
      failBox.append(failBadge, failDetail, actions);

      if (msg.original) {
        const origBox = el("div", "original-peek");
        origBox.append(
          messageLabels.node("div", "original-peek-label", () => t("chat.originalLang", { lang: langLabel(msg.source_lang) })),
          el("div", "original-peek-text", msg.original),
        );
        failBox.append(origBox);
      }

      bubble.append(failBox);
      row.append(bubble);
      return row;
    }

    /* ---------- Incoming Ready Translation (3-Kind Segments) ---------- */
    const content = el("div", "bubble-content");
    content.dir = "auto";
    content.lang = msg.target_lang || store.profile.language;
    content.dataset.selectableMsg = "1";
    content.dataset.messageId = msg.id;
    content.dataset.view = "translation";

    const segments = Array.isArray(msg.segments) ? msg.segments : [];
    const msgRefs = Array.isArray(msg.refs) ? msg.refs : [];
    const activeSegIdx = expandedAnnotation.has(msg.id)
      ? expandedAnnotation.get(msg.id)
      : -1;
    let activeSegmentData = null;

    if (segments.length > 0) {
      let charOffset = 0;
      segments.forEach((seg, segIdx) => {
        const text = String(seg.text || "");
        const start = charOffset;
        charOffset += Array.from(text).length;

        const kind = normalizeSegmentKind(seg);

        if (kind === "plain") {
          content.append(document.createTextNode(text));
          return;
        }

        // 1. Professional Term: Bold + Hover/Click Floating Tooltip
        if (kind === "term") {
          const termEl = el("span", "seg-term", text);
          if (seg.note) {
            termEl.tabIndex = 0;
            messageLabels.attrs(termEl, () => t("chat.termLabel", { text, note: seg.note }), "aria-label");
            termEl.addEventListener("mouseenter", () => {
              if (!window.getSelection()?.toString().length) {
                showTermTooltip(termEl, { msg, seg, start, pinned: false });
              }
            });
            termEl.addEventListener("mouseleave", () => {
              if (!termPinned) hideTermTooltip(false);
            });
            termEl.addEventListener("focus", () => {
              showTermTooltip(termEl, { msg, seg, start, pinned: false });
            });
            termEl.addEventListener("click", (e) => {
              if (window.getSelection()?.toString().length) return;
              e.stopPropagation();
              if (termTooltipEl && activeTermAnchor === termEl && termPinned) {
                hideTermTooltip(true);
              } else {
                showTermTooltip(termEl, { msg, seg, start, pinned: true });
              }
            });
          }
          content.append(termEl);
          return;
        }

        // 2. Special Phrase (dashed underline) OR 3. Doc Ref (yellow highlighter)
        const isDocRef = kind === "doc_ref";
        const isOpen = activeSegIdx === segIdx;
        if (isOpen) {
          activeSegmentData = { seg, start, kind };
        }

        const btn = el(
          "span",
          isDocRef ? "seg-doc-ref" : "seg-phrase",
          text,
        );
        // An actual button is an atomic inline box; long phrases must wrap as text.
        btn.tabIndex = 0;
        btn.dataset.segmentIndex = String(segIdx);
        btn.setAttribute("role", "button");
        btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
        messageLabels.attrs(btn, () => t(isDocRef ? "chat.openRef" : "chat.openPhrase", { text }), "aria-label");
        btn.onkeydown = (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          btn.click();
        };
        btn.onclick = () => {
          if (window.getSelection()?.toString().length) return;
          if (expandedAnnotation.get(msg.id) === segIdx) {
            expandedAnnotation.delete(msg.id);
          } else {
            expandedAnnotation.set(msg.id, segIdx);
          }
          const restoreFocus = document.activeElement === btn;
          renderMessages();
          if (restoreFocus) {
            msgRowMap.get(msgId)?.querySelector(`[data-segment-index="${segIdx}"]`)?.focus({ preventScroll: true });
          }
          if (isDocRef) {
            const ref = normalizeRef(seg.refs?.[0] || msgRefs[0]);
            if (ref) rightTabs.openDocumentRef(ref);
          }
        };
        content.append(btn);
      });
    } else {
      content.textContent = msg.translation || msg.original || "";
    }

    bubble.append(content);

    // Optional Expanded Original Text Peek
    if (expandedOriginal.has(msg.id) && msg.original) {
      const origBox = el("div", "original-peek");
      origBox.append(
        messageLabels.node("div", "original-peek-label", () => t("chat.originalLang", { lang: langLabel(msg.source_lang) })),
      );
      const origText = el("div", "original-peek-text", msg.original);
      origText.dir = "auto";
      origText.lang = msg.source_lang || "";
      origText.dataset.selectableMsg = "1";
      origText.dataset.messageId = msg.id;
      origText.dataset.view = "original";
      origBox.append(origText);
      bubble.append(origBox);
    }

    // Bubble Footer
    const footer = el("div", "bubble-footer");
    const footerLeft = el("div", "bubble-footer-actions");

    if (msg.original) {
      const peekOpen = expandedOriginal.has(msg.id);
      const peekBtn = el(
        "button",
        "bubble-micro-btn" + (peekOpen ? " is-active" : ""),
      );
      peekBtn.type = "button";
      peekBtn.append(
        icon("translate"),
        messageLabels.node("span", "", peekOpen ? "chat.hideOriginal" : "chat.showOriginal"),
      );
      peekBtn.onclick = () => {
        if (expandedOriginal.has(msg.id)) expandedOriginal.delete(msg.id);
        else expandedOriginal.add(msg.id);
        renderMessages();
      };
      footerLeft.append(peekBtn);
    }

    if (msgRefs.length > 0) {
      const refsOpen = expandedRefs.has(msg.id);
      const refBtn = el(
        "button",
        "bubble-micro-btn is-doc" + (refsOpen ? " is-active" : ""),
      );
      refBtn.type = "button";
      refBtn.setAttribute("aria-expanded", String(refsOpen));
      refBtn.append(
        icon("fileText"),
        messageLabels.node("span", "", () => t("chat.refsCount", { count: msgRefs.length })),
      );
      refBtn.onclick = () => {
        if (refsOpen) {
          expandedRefs.delete(msg.id);
        } else {
          expandedRefs.add(msg.id);
          rightTabs.openDocumentRef(normalizeRef(msgRefs[0]));
        }
        renderMessages();
      };
      footerLeft.append(refBtn);
    }

    if (insights) {
      const insightBtn = el("button", "bubble-micro-btn is-insight-pill");
      insightBtn.type = "button";
      insightBtn.append(icon("compass"), messageLabels.node("span", "", "chat.viewNotes"));
      insightBtn.onclick = () => {
        setActiveInsightMessageId(msg.id);
        if (window.innerWidth < 960) {
          setMobileTab("insights");
        }
        rightTabs.showNotes();
      };
      footerLeft.append(insightBtn);
    }

    footer.append(footerLeft);
    if (msg.created_at) {
      footer.append(messageLabels.node("time", "", () => formatTime(msg.created_at)));
    }
    bubble.append(footer);
    row.append(bubble);

    // Inline Annotation Card for clicked Phrase or Doc Ref
    if (activeSegmentData) {
      const { seg, start, kind } = activeSegmentData;
      const isDocCard = kind === "doc_ref";
      const card = el(
        "div",
        "annotation-card" + (isDocCard ? " is-doc-card" : ""),
      );

      const aHead = el("div", "annotation-head");
      const aTitle = el("span", "annotation-title");
      aTitle.append(
        icon(isDocCard ? "fileText" : "sparkles"),
        messageLabels.node("span", "", isDocCard ? "chat.references" : "chat.phrase"),
      );
      const aQuote = el("span", "annotation-quote", seg.text);
      const aClose = el("button", "btn-icon");
      aClose.type = "button";
      aClose.style.width = "26px";
      aClose.style.height = "26px";
      messageLabels.attrs(aClose, "chat.closeAnnotation", "aria-label");
      aClose.append(icon("x"));
      aClose.onclick = () => {
        expandedAnnotation.delete(msg.id);
        renderMessages();
      };
      aHead.append(aTitle, aQuote, aClose);
      card.append(aHead);

      if (seg.note) {
        const aBody = el("p", "annotation-body", seg.note);
        aBody.dir = "auto";
        card.append(aBody);
      }

      const segRefs =
        Array.isArray(seg.refs) && seg.refs.length > 0
          ? seg.refs
          : isDocCard
            ? msgRefs
            : [];
      if (segRefs.length > 0) {
        card.append(buildRefList(segRefs, rightTabs.openDocumentRef, messageLabels));
      }

      const aFooter = el("div", "annotation-footer");
      const askBtn = el("button", "btn btn-tonal btn-xs");
      askBtn.type = "button";
      askBtn.append(icon("sparkles"), messageLabels.node("span", "", "chat.ask"));
      askBtn.onclick = () =>
        openPrivateSideChat({
          message_id: msg.id,
          view: "translation",
          selection: seg.text,
          selection_start: start,
        });
      aFooter.append(askBtn);
      card.append(aFooter);

      row.append(card);
    }

    // Inline Message-Level Refs Drawer
    if (expandedRefs.has(msg.id) && msgRefs.length > 0) {
      const refsCard = el("div", "msg-refs-card");
      const rHead = el("div", "msg-refs-head");
      rHead.append(messageLabels.node("span", "", "chat.references"));
      const rClose = el("button", "btn-icon");
      rClose.type = "button";
      rClose.style.width = "24px";
      rClose.style.height = "24px";
      messageLabels.attrs(rClose, "chat.closeAnnotation", "aria-label");
      rClose.append(icon("x"));
      rClose.onclick = () => {
        expandedRefs.delete(msg.id);
        renderMessages();
      };
      rHead.append(rClose);
      refsCard.append(rHead, buildRefList(msgRefs, rightTabs.openDocumentRef, messageLabels));
      row.append(refsCard);
    }

    return row;
  }

  /* ==================== Right Top: Insights / 备注 Panel Builder ==================== */
  function refreshMobileNotesLabel() {
    const count = Number(insightsCountBadge.textContent);
    mobileTabBtns.insights.textContent = count > 0
      ? `${t("chat.insightsDocs")} (${count})` : t("chat.insightsDocs");
  }

  function renderInsightsPanel() {
    noteLabels.clear();
    const meeting = store.meeting;
    insightCardMap.clear();
    insightsList.replaceChildren();

    const messages = Array.isArray(meeting?.messages) ? meeting.messages : [];
    const insightEntries = [];

    for (const msg of messages) {
      if (msg.is_mine || msg.translation_status !== "ready") continue;
      const ins = normalizeInsights(msg.insights);
      if (!ins) continue;
      insightEntries.push({ msg, ins });
    }

    insightsCountBadge.textContent = String(insightEntries.length);
    insightsCountBadge.hidden = insightEntries.length === 0;
    refreshMobileNotesLabel();

    if (insightEntries.length === 0) {
      const empty = el("div", "insights-empty");
      const eIcon = el("div", "insights-empty-icon");
      eIcon.append(icon("compass"));
      empty.append(
        eIcon,
        noteLabels.node("div", "", "chat.notesEmpty"),
      );
      insightsList.append(empty);
      return;
    }

    for (const { msg, ins } of insightEntries) {
      const card = el("article", "insight-card");
      card.dataset.msgId = msg.id;
      if (store.activeInsightMessageId === msg.id) {
        card.classList.add("is-highlighted");
      }
      insightCardMap.set(msg.id, card);

      // Card Header (Clickable -> scrolls & highlights left message!)
      const head = el("button", "insight-card-head");
      head.type = "button";
      noteLabels.attrs(head, "chat.findMessage", "title");
      const snippetText = (msg.translation || msg.original || "").replace(/\s+/g, " ").trim();
      head.append(
        snippetText ? el("span", "insight-msg-snippet", snippetText)
          : noteLabels.node("span", "insight-msg-snippet", "chat.peerMessage"),
        noteLabels.node("time", "insight-msg-time", () => formatTime(msg.created_at)),
      );
      head.onclick = () => {
        setActiveInsightMessageId(msg.id);
        if (window.innerWidth < 960) {
          setMobileTab("chat");
        }
        requestAnimationFrame(() =>
          syncActiveInsightHighlight({ scrollLeft: true }),
        );
      };

      const body = el("div", "insight-card-body");

      // 1. 潜台词 (subtext)
      if (ins.subtext) {
        const block = el("div", "insight-block");
        const tag = el("span", "insight-tag is-subtext");
        tag.append(icon("compass"), noteLabels.node("span", "", "chat.subtext"));
        block.append(tag, el("p", "insight-text", ins.subtext));
        body.append(block);
      }

      // 2. 风险提示 (risk)
      if (ins.risk) {
        const block = el("div", "insight-block");
        const tag = el("span", "insight-tag is-risk");
        tag.append(icon("shieldAlert"), noteLabels.node("span", "", "chat.risk"));
        block.append(tag, el("p", "insight-text", ins.risk));
        body.append(block);
      }

      // 3. 推荐的问问 AI 问题 (suggested_questions) — Clickable!
      if (ins.suggested_questions.length > 0) {
        const block = el("div", "insight-block");
        const tag = el("span", "insight-tag is-questions");
        tag.append(icon("sparkles"), noteLabels.node("span", "", "chat.questions"));

        const qList = el("div", "insight-questions-list");
        for (const q of ins.suggested_questions) {
          const qBtn = el("button", "insight-question-pill");
          qBtn.type = "button";
          qBtn.dir = "auto";
          qBtn.textContent = q;
          qBtn.onclick = () => openRecommendedQuestion(msg, q);
          qList.append(qBtn);
        }
        block.append(tag, qList);
        body.append(block);
      }

      // 4. 不确定项提醒 (uncertainty)
      if (ins.uncertainty) {
        const block = el("div", "insight-block");
        const tag = el("span", "insight-tag is-uncertainty");
        tag.append(icon("helpCircle"), noteLabels.node("span", "", "chat.uncertainty"));
        block.append(tag, el("p", "insight-text", ins.uncertainty));
        body.append(block);
      }

      card.append(head, body);
      insightsList.append(card);
    }
  }

  /* ==================== Render Sub-routines ==================== */
  function scrollToBottom(smooth = false) {
    streamWrap.scrollTo({
      top: streamWrap.scrollHeight,
      behavior: smooth ? "smooth" : "instant",
    });
  }

  function renderHeader() {
    const meeting = store.meeting;
    if (!meeting) return;

    const myLang = meeting.me?.language || store.profile.language;
    const peer = meeting.peer || {};
    const peerLang = peer.language || "";
    const isEnded = meeting.status === "ended" || !!store.meetingEndedReason;
    const peerOnline = peer.online !== false && !isEnded;

    peerGlyphEl.textContent = langGlyph(peerLang || "en");
    peerDotEl.className =
      "peer-avatar-dot" +
      (isEnded ? " is-left" : peerOnline ? "" : " is-offline");

    peerNameEl.textContent = store.replay ? (peer.display_name || t("history.review")) : isEnded
      ? t("chat.left")
      : peerOnline
        ? t("chat.online")
        : t("chat.connecting");

    if (meeting.title) {
      meetingTitleEl.textContent = `· ${meeting.title}`;
      meetingTitleEl.hidden = false;
    } else {
      meetingTitleEl.hidden = true;
    }

    const arrow = currentLocale() === "ar" ? "←" : "→";
    langPairEl.textContent = peerLang
      ? `${langLabel(peerLang)} ${arrow} ${langLabel(myLang)}`
      : langLabel(myLang);

    if (codePillBtn.classList.contains("is-copied")) {
      codePillText.textContent = t("chat.copied");
    } else {
      codePillText.textContent =
        meeting.formatted_code || formatMeetingCode(meeting.code);
    }

    const docCount = (meeting.documents || []).length;
    docsBadge.textContent = String(docCount);
    docsBadge.classList.toggle("is-zero", docCount === 0);

    rightLangSwitcher.sync();
    mobileLangSwitcher.sync();

    const exitLabel = t(store.replay ? "chat.home" : "chat.leave");
    for (const control of [leaveBtn, mobileLeaveBtn]) {
      control.title = control.ariaLabel = exitLabel;
      control.style.color = store.replay ? "var(--ink-secondary)" : "var(--g-red)";
      control.replaceChildren(icon(store.replay ? (currentLocale() === "ar" ? "chevronRight" : "chevronLeft") : "logOut"));
    }
    composerLangTag.textContent = langLabel(myLang);
    composerInput.placeholder = store.replay ? t("history.readOnly") : isEnded
      ? t("chat.ended")
      : t("chat.composer", { lang: langLabel(myLang) });
    paintComposer();
  }

  function renderBanner() {
    if (store.replay) {
      banner.hidden = true;
      return;
    }
    const isEnded = store.meeting?.status === "ended" || !!store.meetingEndedReason;
    if (isEnded) {
      banner.hidden = false;
      banner.className = "chat-banner is-ended";
      const backHome = el("button", "btn btn-secondary btn-sm", t("chat.home"));
      backHome.type = "button";
      backHome.onclick = async () => {
        await memoCtrl.flushSave();
        closeAllDrawers();
        onLeaveToHome?.();
      };
      banner.replaceChildren(
        icon("alertCircle"),
        el("span", "", t("chat.ended")),
        backHome,
      );
      return;
    }

    if (store.wsState === "reconnecting") {
      banner.hidden = false;
      banner.className = "chat-banner";
      banner.replaceChildren(
        el("span", "spinner"),
        el("span", "", t("chat.reconnecting")),
      );
      return;
    }

    banner.hidden = true;
  }

  function renderMessages({ forceScroll = false } = {}) {
    messageLabels.clear();
    const meeting = store.meeting;
    if (!meeting) return;

    const confirmed = Array.isArray(meeting.messages) ? meeting.messages : [];
    const optimistic = Array.from(store.pendingMessages.values());
    const all = [...confirmed, ...optimistic];

    const wasAtBottom = userNearBottom;
    msgRowMap.clear();
    stream.replaceChildren();

    if (all.length === 0) {
      const empty = el("div", "chat-empty");
      const eIcon = el("div", "chat-empty-icon");
      eIcon.append(icon("sparkles"));
      const languageNames = () => ({
        myLang: langLabel(store.meeting?.me?.language || store.profile.language),
        peerLang: langLabel(store.meeting?.peer?.language || "en"),
      });
      empty.append(
        eIcon,
        messageLabels.node("h3", "", "chat.ready"),
        messageLabels.node("p", "", () => t("chat.welcome", languageNames())),
      );

      const tips = el("div", "chat-empty-tips");
      const addTip = (color, key) => {
        const r = el("div", "chat-empty-tip-row");
        r.append(el("span", `status-dot ${color}`), messageLabels.node("span", "", key));
        tips.append(r);
      };
      addTip("blue", "chat.tipTerms");
      addTip("yellow", "chat.tipFiles");
      addTip("green", "chat.tipMemo");
      empty.append(tips);
      stream.append(empty);
      return;
    }

    for (const msg of all) {
      stream.append(buildMessageRow(msg));
    }

    if (forceScroll || wasAtBottom) {
      requestAnimationFrame(() => scrollToBottom(false));
      scrollBottomBtn.hidden = true;
    } else {
      scrollBottomBtn.hidden = false;
    }
  }

  function renderDocsDrawer() {
    const meeting = store.meeting;
    const docs = meeting?.documents || [];
    const focused = drawerDocsList.contains(document.activeElement)
      ? [...drawerDocsList.querySelectorAll("button")].indexOf(document.activeElement) : -1;
    drawerDocsList.replaceChildren();
    for (const item of drawerUploads) {
      drawerDocsList.append(buildDocumentCard(item, { uploading: true, compact: true }));
    }
    if (docs.length === 0 && drawerUploads.size === 0) {
      drawerDocsList.append(
        el(
          "div",
          "drawer-empty",
          t("chat.filesEmpty"),
        ),
      );
      return;
    }
    for (const doc of docs) {
      drawerDocsList.append(
        buildDocumentCard(doc, {
          compact: true,
          onOpen: file => {
            closeAllDrawers();
            rightTabs.openDocument(file.doc_id || file.id);
          },
          onRemove: async (d) => {
            try {
              if (d.doc_id) await deleteDocument(d.doc_id, meeting);
              if (!sameMeetingRound(store.meeting, meeting)) return;
              removeDocumentFromMeeting(d.doc_id || d.id);
              showToast?.(t("chat.removed"), "info");
            } catch (err) {
              showToast?.(err.message || t("chat.removeFailed"), "error");
            }
          },
        }),
      );
    }
    if (focused >= 0) drawerDocsList.querySelectorAll("button")[focused]?.focus({ preventScroll: true });
  }

  function resetSessionUi() {
    drawerUploads.clear();
    messageLabels.clear();
    noteLabels.clear();
    expandedOriginal.clear();
    expandedRefs.clear();
    expandedAnnotation.clear();
    seenMessageIds.clear();
    retryingIds.clear();
    msgRowMap.clear();
    insightCardMap.clear();
    userNearBottom = true;
    closeAllDrawers();
    hideSelectionPill();
    hideTermTooltip(true);
    memoCtrl.reset();
    rightTabs.reset();
    setMobileTab("chat");
    composerInput.value = "";
    composerInput.style.height = "";
  }

  function render(topic = "all") {
    if (renderedLocale !== currentLocale() || topic === "locale") {
      renderedLocale = currentLocale();
      labels.refresh();
      memoCtrl.refreshLocale();
      rightTabs.refreshLocale();
      notesSplitter.refreshLocale();
      chatSplitter.refreshLocale();
      messageLabels.refresh();
      noteLabels.refresh();
      sideLabels.refresh();
      tooltipLabels.refresh();
      refreshMobileNotesLabel();
    }
    if (!store.meeting) return;
    if (topic === "ws") {
      renderBanner();
      return;
    }
    if (topic === "activeInsight") {
      syncActiveInsightHighlight();
      return;
    }
    if (topic === "memo") {
      memoCtrl.hydrateFromMeeting();
      return;
    }

    renderHeader();
    renderBanner();

    if (topic === "all" || topic === "meeting" || topic === "documents") {
      rightTabs.syncDocuments(store.meeting, store.meeting.documents);
    }

    if (topic === "documents") {
      if (activeDrawer === "docs") renderDocsDrawer();
      return;
    }

    if (topic === "all" || topic === "meeting" || topic === "messages") {
      renderMessages();
      renderInsightsPanel();
      memoCtrl.hydrateFromMeeting();
    }

    if (activeDrawer === "docs") {
      renderDocsDrawer();
    }
  }

  return {
    render,
    resetSessionUi,
    closeAllDrawers,
    focusComposer: () => composerInput.focus(),
  };
}
