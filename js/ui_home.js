/**
 * 译拍即合 Yipact — Home View, Create/Join Modals & Waiting Room
 */

import {
  createMeeting,
  deleteDocument,
  joinMeeting,
  leaveMeeting,
  uploadDocument,
} from "./api.js";
import { createLocaleBindings, t } from "./i18n.js";
import { brandMarkSvg, el, icon } from "./icons.js";
import {
  addDocumentToMeeting,
  copyToClipboard,
  fileExtension,
  formatBytes,
  formatMeetingCode,
  langLabel,
  removeDocumentFromMeeting,
  setProfile,
  store,
  stripMeetingCode,
} from "./state.js";
import { createLanguageButton, changeLanguage } from "./ui_language.js";

const ACCEPTED_EXTS = ".txt,.md,.csv,.json,.docx,.pdf";

let activeModalBackdrop = null;
let activeModalEsc = null;
let refreshModalLocale = null;
let disposeModal = null;

function closeHomeModal() {
  disposeModal?.();
  disposeModal = null;
  refreshModalLocale = null;
  if (activeModalEsc) {
    document.removeEventListener("keydown", activeModalEsc);
    activeModalEsc = null;
  }
  if (activeModalBackdrop) {
    activeModalBackdrop.remove();
    activeModalBackdrop = null;
  }
}

/**
 * Shared crisp file card used in Create Modal, Waiting Room, and Docs Drawer.
 */
export function buildDocumentCard(doc, { onOpen, onRemove, uploading = false, compact = false } = {}) {
  const card = el("div", "doc-card");
  const filename = doc.filename || doc.name || t("file.untitled");
  const ext = fileExtension(filename);

  const badge = el("div", `doc-ext-badge ext-${ext}`, ext);
  const info = el("div", "doc-info");
  const name = el(onOpen ? "button" : "div", "doc-name", filename);
  name.dir = "auto";
  name.title = filename;
  if (onOpen) {
    name.type = "button";
    name.onclick = () => onOpen(doc);
  }
  info.append(name);

  const meta = el("div", "doc-meta");
  if (uploading) {
    meta.append(el("span", "spinner"), el("span", "", t("home.uploading")));
  } else {
    meta.textContent = doc.size_bytes !== undefined ? formatBytes(doc.size_bytes) : t("file.ready");
  }
  info.append(meta);

  if (!compact && !uploading && doc.summary) {
    info.append(el("p", "doc-summary", doc.summary));
  }

  if (!compact && !uploading && Array.isArray(doc.keywords) && doc.keywords.length > 0) {
    const kwWrap = el("div", "doc-keywords");
    for (const kw of doc.keywords.slice(0, 5)) {
      kwWrap.append(el("span", "doc-kw", kw));
    }
    info.append(kwWrap);
  }

  card.append(badge, info);

  if (onRemove && !uploading) {
    const delBtn = el("button", "btn-icon");
    delBtn.type = "button";
    delBtn.title = t("file.remove", { name: filename });
    delBtn.setAttribute("aria-label", delBtn.title);
    delBtn.append(icon("trash"));
    delBtn.onclick = async () => {
      delBtn.disabled = true;
      try { await onRemove(doc); } finally { delBtn.disabled = false; }
    };
    card.append(delBtn);
  }

  return card;
}

function buildBrandLockup() {
  const lockup = el("div", "brand-lockup");
  const mark = el("span", "brand-mark");
  mark.append(brandMarkSvg());
  const text = el("span", "brand-text");
  text.append(el("span", "brand-cn", "译拍即合"), el("span", "brand-en", "Yipact"));
  lockup.append(mark, text);
  return lockup;
}

function buildLanguageSelect(initialValue) {
  const wrap = el("div", "select-wrap");
  const select = el("select", "select");
  for (const [code, label] of Object.entries(store.languages)) {
    const opt = el("option", "", label);
    opt.value = code;
    select.append(opt);
  }
  select.value = initialValue || store.profile.language || "zh";
  const chev = el("span", "select-chevron");
  chev.append(icon("chevronDown"));
  wrap.append(select, chev);
  return { wrap, select };
}

function bindLanguageSelect(select, form, showToast) {
  select.onchange = async () => {
    select.disabled = true;
    form.inert = true;
    try {
      await changeLanguage(select.value);
    } catch (err) {
      select.value = store.profile.language;
      showToast?.(err.message, "error");
    } finally {
      form.inert = false;
      select.disabled = false;
      select.focus();
    }
  };
}

/* ==========================================================================
   HOME VIEW CONTROLLER
   ========================================================================== */

export function createHomeController({
  homeEl,
  waitingEl,
  openSettings,
  onEnterMeeting,
  onLeaveToHome,
  showToast,
}) {
  /* ---------- Build Static Home DOM Structure ---------- */
  const labels = createLocaleBindings();
  const homeTopbar = el("header", "home-topbar");
  homeTopbar.append(buildBrandLockup());

  const homeTopActions = el("div", "topbar-actions");
  const homeLangSwitcher = createLanguageButton({ showToast });

  const topSettingsBtn = el("button", "btn btn-secondary btn-sm");
  topSettingsBtn.type = "button";
  topSettingsBtn.append(icon("settings"), el("span", "", labels.text("ui.settings")));
  topSettingsBtn.onclick = () => openSettings({ level: 1 });

  homeTopActions.append(homeLangSwitcher.element, topSettingsBtn);
  homeTopbar.append(homeTopActions);

  const homeMain = el("main", "home-main");

  const heroTitle = el("h1", "hero-title", labels.text("home.headline"));
  const heroSub = el("p", "hero-subtitle", labels.text("home.intro"));

  const grid = el("div", "home-actions-grid");

  // Card 1: Create Meeting
  const createCard = el("button", "action-card is-primary");
  createCard.type = "button";
  const cIcon = el("div", "action-card-icon");
  cIcon.append(icon("videoPlus"));
  const cArrow = el("span", "action-card-arrow");
  cArrow.append(icon("arrowRight"));
  createCard.append(
    cIcon,
    cArrow,
    el("div", "action-card-title", labels.text("home.create")),
    el("div", "action-card-desc", labels.text("home.createHint")),
  );
  createCard.onclick = () => openCreateMeetingModal();

  // Card 2: Join Meeting
  const joinCard = el("button", "action-card is-secondary");
  joinCard.type = "button";
  const jIcon = el("div", "action-card-icon");
  jIcon.append(icon("keypad"));
  const jArrow = el("span", "action-card-arrow");
  jArrow.append(icon("arrowRight"));
  joinCard.append(
    jIcon,
    jArrow,
    el("div", "action-card-title", labels.text("home.join")),
    el("div", "action-card-desc", labels.text("home.joinHint")),
  );
  joinCard.onclick = () => openJoinMeetingModal();

  grid.append(createCard, joinCard);

  homeMain.append(heroTitle, heroSub, grid);
  homeEl.replaceChildren(homeTopbar, homeMain);

  /* ---------- Build Static Waiting Room DOM Structure ---------- */
  const waitTopbar = el("header", "home-topbar");
  waitTopbar.append(buildBrandLockup());
  const waitTopActions = el("div", "topbar-actions");
  const waitLangSwitcher = createLanguageButton({ showToast });
  const waitSettingsBtn = el("button", "btn btn-secondary btn-sm");
  waitSettingsBtn.type = "button";
  waitSettingsBtn.append(icon("settings"), el("span", "", labels.text("ui.settings")));
  waitSettingsBtn.onclick = () => openSettings({ level: 1 });
  waitTopActions.append(waitLangSwitcher.element, waitSettingsBtn);
  waitTopbar.append(waitTopActions);

  const waitMain = el("main", "waiting-main");
  const waitCard = el("section", "waiting-card");

  // 4-Color Google Orbital Stage
  const orbitStage = el("div", "orbit-stage");
  orbitStage.setAttribute("aria-hidden", "true");
  const ring1 = el("div", "orbit-ring");
  const ring2 = el("div", "orbit-ring orbit-ring-inner");
  const trackOuter = el("div", "orbit-track");
  trackOuter.append(el("span", "orbit-dot blue"), el("span", "orbit-dot green"));
  const trackInner = el("div", "orbit-track orbit-track-inner");
  trackInner.append(el("span", "orbit-dot red"), el("span", "orbit-dot yellow"));
  const core = el("div", "orbit-core");
  core.append(brandMarkSvg());
  orbitStage.append(ring1, ring2, trackOuter, trackInner, core);

  const waitHeading = el("h2", "waiting-title", labels.text("home.wait"));
  const waitSub = el(
    "p",
    "waiting-subtitle",
    labels.text("home.share"),
  );

  // Code Box
  const codeBox = el("div", "code-box");
  codeBox.append(el("span", "code-label", labels.text("home.code")));
  const codeDigits = el("div", "code-digits", "--- - --- - ---");
  const copyBtn = el("button", "btn btn-secondary btn-sm copy-code-btn");
  copyBtn.type = "button";
  copyBtn.append(icon("copy"), el("span", "", labels.text("home.copy")));
  let copyTimer = null;
  copyBtn.onclick = async () => {
    const formatted = store.meeting?.formatted_code || "";
    if (!formatted) return;
    const ok = await copyToClipboard(formatted);
    if (ok) {
      copyBtn.classList.add("is-copied");
      copyBtn.replaceChildren(icon("check"), el("span", "", t("home.copied")));
      showToast?.(t("home.copied"), "success");
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyBtn.replaceChildren(icon("copy"), el("span", "", t("home.copy")));
      }, 2200);
    } else {
      showToast?.(t("home.copyFail"), "warning");
    }
  };
  codeBox.append(codeDigits, copyBtn);

  // Meta Pills
  const waitPills = el("div", "waiting-meta-pills");
  const waitLangPill = el("span", "meta-pill");
  const waitTitlePill = el("span", "meta-pill");
  waitTitlePill.hidden = true;
  waitPills.append(waitLangPill, waitTitlePill);

  // Attached Documents Box (also supports uploading more files while waiting!)
  const waitDocsBox = el("div", "waiting-docs-box");
  const waitDocsHead = el("div", "waiting-docs-head");
  const waitDocsLabel = el("span", "", labels.text("home.materials"));
  const waitAddFileInput = el("input");
  waitAddFileInput.type = "file";
  waitAddFileInput.accept = ACCEPTED_EXTS;
  waitAddFileInput.multiple = true;
  waitAddFileInput.hidden = true;

  const waitAddDocBtn = el("button", "btn btn-ghost btn-sm");
  waitAddDocBtn.type = "button";
  waitAddDocBtn.append(icon("plus"), el("span", "", labels.text("home.add")));
  waitAddDocBtn.onclick = () => waitAddFileInput.click();

  waitAddFileInput.onchange = async () => {
    const files = Array.from(waitAddFileInput.files || []);
    waitAddFileInput.value = "";
    if (!files.length || !store.meeting?.code) return;
    waitAddDocBtn.disabled = true;
    for (const file of files) {
      try {
        const doc = await uploadDocument(file, store.meeting.code);
        addDocumentToMeeting(doc);
        showToast?.(t("file.added", { name: doc.filename }), "success");
      } catch (err) {
        showToast?.(err.message || t("error.request"), "error");
      }
    }
    waitAddDocBtn.disabled = false;
  };

  waitDocsHead.append(waitDocsLabel, waitAddDocBtn, waitAddFileInput);
  const waitDocsList = el("div", "doc-list");
  waitDocsBox.append(waitDocsHead, waitDocsList);

  // Actions
  const waitActions = el("div", "waiting-actions");
  const leaveWaitBtn = el("button", "btn btn-danger-ghost");
  leaveWaitBtn.type = "button";
  leaveWaitBtn.append(icon("logOut"), el("span", "", labels.text("home.leave")));
  leaveWaitBtn.onclick = async () => {
    const code = store.meeting?.code;
    leaveWaitBtn.disabled = true;
    try {
      if (code) await leaveMeeting(code);
    } catch {
      // Even if server already cleaned up, exit smoothly
    } finally {
      leaveWaitBtn.disabled = false;
      onLeaveToHome?.();
    }
  };
  waitActions.append(leaveWaitBtn);

  waitCard.append(
    orbitStage,
    waitHeading,
    waitSub,
    codeBox,
    waitPills,
    waitDocsBox,
    waitActions,
  );
  waitMain.append(waitCard);
  waitingEl.replaceChildren(waitTopbar, waitMain);

  /* ---------- Create Meeting Floating Modal ---------- */
  function openCreateMeetingModal() {
    closeHomeModal();
    const labels = createLocaleBindings();

    const backdrop = el("div", "modal-backdrop");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    labels.bind(backdrop, "ariaLabel", "home.create");

    const sheet = el("div", "modal-sheet");

    const header = el("div", "modal-header");
    header.append(el("h2", "modal-title", labels.text("home.create")));
    const closeBtn = el("button", "btn-icon");
    closeBtn.type = "button";
    labels.bind(closeBtn, "ariaLabel", "ui.close");
    closeBtn.append(icon("x"));
    closeBtn.onclick = () => { if (!submitting) closeHomeModal(); };
    header.append(closeBtn);

    const form = el("form", "meeting-form");
    const body = el("div", "modal-body");

    // 1. My Language
    const langGroup = el("div", "field-group");
    const langLbl = el("label", "field-label");
    langLbl.append(el("span", "", labels.text("ui.language")));
    const { wrap: langSelectWrap, select: langSelect } = buildLanguageSelect(
      store.profile.language,
    );
    langSelect.id = "meeting-language";
    langLbl.htmlFor = langSelect.id;
    langGroup.append(langLbl, langSelectWrap);

    // 2. Meeting Title (optional)
    const titleGroup = el("div", "field-group");
    const titleLbl = el("label", "field-label");
    titleLbl.append(el("span", "", labels.text("home.title")), el("span", "field-hint", labels.text("ui.optional")));
    const titleInput = el("input", "input");
    titleInput.id = "meeting-title";
    titleLbl.htmlFor = titleInput.id;
    titleInput.type = "text";
    titleInput.maxLength = 80;
    labels.bind(titleInput, "placeholder", "home.titleExample");
    titleGroup.append(titleLbl, titleInput);

    // 3. Pre-meeting File Upload Dropzone
    const docGroup = el("div", "field-group");
    const docLbl = el("div", "field-label");
    docLbl.append(
      el("span", "", labels.text("home.materials")),
      el("span", "field-hint", labels.text("ui.optional")),
    );

    const dropzone = el("div", "dropzone");
    dropzone.setAttribute("role", "button");
    dropzone.tabIndex = 0;
    const dzIcon = el("div", "dropzone-icon");
    dzIcon.append(icon("upload"));
    const dzTitle = el("div", "dropzone-title");
    dzTitle.append(
      el("span", "", labels.text("home.drop")),
    );
    const dzSub = el("div", "dropzone-sub", "TXT · MD · CSV · JSON · DOCX · PDF");
    dropzone.append(dzIcon, dzTitle, dzSub);

    const fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = ACCEPTED_EXTS;
    fileInput.multiple = true;
    fileInput.hidden = true;

    const uploadedDocs = [];
    let discarded = false;
    let attached = false;
    disposeModal = () => {
      discarded = true;
      if (!attached) {
        for (const {doc} of uploadedDocs) {
          if (doc.doc_id) deleteDocument(doc.doc_id).catch(() => {});
        }
      }
    };
    let activeUploads = 0;
    const docsList = el("div", "doc-list");

    const errorBox = el("p", "modal-error");
    errorBox.hidden = true;
    errorBox.setAttribute("role", "alert");

    function updateSubmitState() {
      submitBtn.disabled = activeUploads > 0 || submitting;
      closeBtn.disabled = cancelBtn.disabled = submitting;
      submitBtn.textContent =
        activeUploads > 0
          ? t("home.parsing", { n: activeUploads })
          : submitting
            ? t("home.creating")
            : t("home.create");
    }

    function renderModalDocs() {
      docsList.replaceChildren();
      for (const item of uploadedDocs) {
        const card = buildDocumentCard(item.doc, {
          uploading: item.uploading,
          compact: true,
          onRemove: async (doc) => {
            const idx = uploadedDocs.indexOf(item);
            if (idx >= 0) uploadedDocs.splice(idx, 1);
            renderModalDocs();
            if (doc.doc_id) await deleteDocument(doc.doc_id).catch(() => {});
          },
        });
        docsList.append(card);
      }
    }

    async function handleFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      errorBox.hidden = true;

      const entries = files.map(file => ({
        uploading: true, doc: { filename: file.name, size_bytes: file.size },
      }));
      uploadedDocs.push(...entries);
      activeUploads += entries.length;
      renderModalDocs();
      updateSubmitState();

      for (const [index, file] of files.entries()) {
        if (discarded) return;
        const entry = entries[index];
        try {
          const uploaded = await uploadDocument(file);
          if (discarded) {
            await deleteDocument(uploaded.doc_id);
            return;
          }
          entry.uploading = false;
          entry.doc = uploaded;
        } catch (err) {
          if (discarded) return;
          uploadedDocs.splice(uploadedDocs.indexOf(entry), 1);
          errorBox.textContent = t("file.failed", { name: file.name, reason: err.message });
          errorBox.hidden = false;
        } finally {
          activeUploads--;
          if (!discarded) {
            renderModalDocs();
            updateSubmitState();
          }
        }
      }
    }

    dropzone.onclick = () => fileInput.click();
    dropzone.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    };
    fileInput.onchange = () => {
      handleFiles(fileInput.files);
      fileInput.value = "";
    };

    dropzone.ondragover = (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    };
    dropzone.ondragleave = () => {
      dropzone.classList.remove("is-dragover");
    };
    dropzone.ondrop = (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      handleFiles(e.dataTransfer?.files);
    };

    docGroup.append(docLbl, dropzone, fileInput, docsList);
    body.append(langGroup, titleGroup, docGroup, errorBox);

    const footer = el("div", "modal-footer");
    const cancelBtn = el("button", "btn btn-ghost", labels.text("ui.cancel"));
    cancelBtn.type = "button";
    cancelBtn.onclick = closeBtn.onclick;

    const submitBtn = el("button", "btn btn-primary", t("home.create"));
    submitBtn.type = "submit";
    footer.append(cancelBtn, submitBtn);

    let submitting = false;
    refreshModalLocale = () => {
      labels.refresh();
      updateSubmitState();
      renderModalDocs();
    };
    bindLanguageSelect(langSelect, form, showToast);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submitting || activeUploads > 0) return;
      submitting = true;
      body.inert = true;
      errorBox.hidden = true;
      updateSubmitState();

      try {
        const language = langSelect.value;
        const title = titleInput.value.trim();
        const doc_ids = uploadedDocs
          .filter((x) => !x.uploading && x.doc?.doc_id)
          .map((x) => x.doc.doc_id);

        const snapshot = await createMeeting({ language, title, doc_ids });
        attached = true;
        await setProfile({ ...store.profile, language });
        closeHomeModal();
        onEnterMeeting?.(snapshot);
      } catch (err) {
        errorBox.textContent = err.message || t("error.request");
        errorBox.hidden = false;
      } finally {
        submitting = false;
        body.inert = false;
        updateSubmitState();
      }
    };

    form.append(body, footer);
    sheet.append(header, form);
    backdrop.append(sheet);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop && !submitting) closeHomeModal();
    });
    activeModalEsc = (e) => {
      if (e.key === "Escape" && !submitting) closeHomeModal();
    };
    document.addEventListener("keydown", activeModalEsc);
    document.body.append(backdrop);
    activeModalBackdrop = backdrop;
  }

  /* ---------- Join Meeting Floating Modal ---------- */
  function openJoinMeetingModal() {
    closeHomeModal();
    const labels = createLocaleBindings();

    const backdrop = el("div", "modal-backdrop");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    labels.bind(backdrop, "ariaLabel", "home.join");

    const sheet = el("div", "modal-sheet is-narrow");

    const header = el("div", "modal-header");
    header.append(el("h2", "modal-title", labels.text("home.join")));
    const closeBtn = el("button", "btn-icon");
    closeBtn.type = "button";
    labels.bind(closeBtn, "ariaLabel", "ui.close");
    closeBtn.append(icon("x"));
    closeBtn.onclick = closeHomeModal;
    header.append(closeBtn);

    const form = el("form", "meeting-form");
    const body = el("div", "modal-body");

    // 9-Digit Code Input with Auto-Formatting XXX-XXX-XXX
    const codeGroup = el("div", "field-group");
    const codeLbl = el("label", "field-label");
    codeLbl.append(
      el("span", "", labels.text("home.code")),
    );
    const codeInput = el("input", "input join-code-input");
    codeInput.id = "meeting-code";
    codeInput.dir = "ltr";
    codeLbl.htmlFor = codeInput.id;
    codeInput.type = "text";
    codeInput.inputMode = "numeric";
    codeInput.autocomplete = "off";
    codeInput.placeholder = "000-000-000";
    codeInput.maxLength = 11;

    codeInput.oninput = () => {
      const formatted = formatMeetingCode(codeInput.value);
      codeInput.value = formatted;
      errorBox.hidden = true;
    };
    codeInput.onpaste = (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData || window.clipboardData).getData("text");
      codeInput.value = formatMeetingCode(pasted);
      errorBox.hidden = true;
    };
    codeGroup.append(codeLbl, codeInput);

    // Language Selector
    const langGroup = el("div", "field-group");
    const langLbl = el("label", "field-label");
    langLbl.append(
      el("span", "", labels.text("ui.language")),
    );
    const { wrap: langSelectWrap, select: langSelect } = buildLanguageSelect(
      store.profile.language,
    );
    langSelect.id = "meeting-language";
    langLbl.htmlFor = langSelect.id;
    langGroup.append(langLbl, langSelectWrap);

    const errorBox = el("p", "modal-error");
    errorBox.hidden = true;
    errorBox.setAttribute("role", "alert");

    body.append(codeGroup, langGroup, errorBox);

    const footer = el("div", "modal-footer");
    const cancelBtn = el("button", "btn btn-ghost", labels.text("ui.cancel"));
    cancelBtn.type = "button";
    cancelBtn.onclick = closeHomeModal;

    const submitBtn = el("button", "btn btn-primary", t("home.join"));
    submitBtn.type = "submit";
    footer.append(cancelBtn, submitBtn);

    let joining = false;
    refreshModalLocale = () => {
      labels.refresh();
      submitBtn.textContent = t(joining ? "home.joining" : "home.join");
    };
    bindLanguageSelect(langSelect, form, showToast);
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (joining) return;
      const digits = stripMeetingCode(codeInput.value);
      if (digits.length !== 9) {
        errorBox.textContent = t("home.codeInvalid");
        errorBox.hidden = false;
        codeInput.focus();
        return;
      }

      joining = true;
      submitBtn.disabled = true;
      submitBtn.textContent = t("home.joining");
      errorBox.hidden = true;

      try {
        const language = langSelect.value;
        const snapshot = await joinMeeting({ code: digits, language });
        await setProfile({ ...store.profile, language });
        closeHomeModal();
        onEnterMeeting?.(snapshot);
      } catch (err) {
        errorBox.textContent = err.message || t("error.meeting");
        errorBox.hidden = false;
      } finally {
        joining = false;
        submitBtn.disabled = false;
        submitBtn.textContent = t("home.join");
      }
    };

    form.append(body, footer);
    sheet.append(header, form);
    backdrop.append(sheet);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeHomeModal();
    });
    activeModalEsc = (e) => {
      if (e.key === "Escape") closeHomeModal();
    };
    document.addEventListener("keydown", activeModalEsc);
    document.body.append(backdrop);
    activeModalBackdrop = backdrop;

    setTimeout(() => codeInput.focus(), 80);
  }

  /* ---------- Reactive Render Update ---------- */
  function render(topic) {
    if (topic === "locale") {
      labels.refresh();
      refreshModalLocale?.();
    }
    homeLangSwitcher.sync();
    waitLangSwitcher.sync();
    // Update Waiting Room if active
    const meeting = store.meeting;
    if (meeting) {
      codeDigits.textContent =
        meeting.formatted_code || formatMeetingCode(meeting.code);

      const waitMyLang = langLabel(meeting.me?.language || store.profile.language);
      waitLangPill.replaceChildren(
        icon("globe"),
        el("span", "", waitMyLang),
      );

      if (meeting.title) {
        waitTitlePill.hidden = false;
        waitTitlePill.replaceChildren(
          icon("messageSquare"),
          el("span", "", meeting.title),
        );
      } else {
        waitTitlePill.hidden = true;
      }

      const docs = meeting.documents || [];
      waitDocsLabel.textContent = `${t("home.materials")} (${docs.length})`;
      waitDocsList.replaceChildren();
      if (docs.length === 0) {
        waitDocsList.append(
          el(
            "div",
            "field-hint",
            t("file.empty"),
          ),
        );
      } else {
        for (const doc of docs) {
          waitDocsList.append(
            buildDocumentCard(doc, {
              onRemove: async (d) => {
                try {
                  if (d.doc_id) await deleteDocument(d.doc_id);
                  removeDocumentFromMeeting(d.doc_id || d.id);

                } catch (err) {
                  showToast?.(err.message || t("error.request"), "error");
                }
              },
            }),
          );
        }
      }
    }
  }

  render();
  return {
    render,
    closeModal: closeHomeModal,
  };
}
