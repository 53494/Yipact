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
import { createUsageExample } from "./ui_example.js";
import { createAccountMenu } from "./ui_account.js";
import { createHistory } from "./ui_history.js";
import {
  addDocumentToMeeting,
  copyToClipboard,
  fileExtension,
  formatBytes,
  formatMeetingCode,
  langLabel,
  removeDocumentFromMeeting,
  sameMeetingRound,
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
  onIdentityChange,
  onLeaveToHome,
  showToast,
}) {
  /* ---------- Build Workspace Home & Navigation ---------- */
  const labels = createLocaleBindings();
  let activeHomeSection = "workspace";
  let refreshUsageExample = null;
  const walkthroughStorageKey = "yipact_workspace_walkthrough_complete_v1";
  let walkthroughComplete = false;
  try { walkthroughComplete = localStorage.getItem(walkthroughStorageKey) === "1"; } catch {}
  let walkthroughGateActive = !walkthroughComplete;
  const homeLangSwitcher = createLanguageButton({ showToast });
  const navButtons = new Map();
  const homePages = new Map();

  const workspaceShell = el("div", "workspace-shell");
  const workspaceSidebar = el("aside", "workspace-sidebar");
  const sidebarBrand = el("div", "workspace-sidebar-brand");
  sidebarBrand.append(buildBrandLockup());
  const workspaceLabel = el("div", "workspace-sidebar-label");
  workspaceLabel.append(labels.text("workspace.label"));
  const workspaceNav = el("nav", "workspace-sidebar-nav");
  labels.bind(workspaceNav, "ariaLabel", "workspace.navLabel");

  const navConfig = [
    { id: "workspace", key: "workspace.nav.home", iconName: "videoPlus" },
    { id: "recent", key: "workspace.nav.recent", iconName: "messageSquare" },
    { id: "example", key: "workspace.nav.example", iconName: "sparkles" },
  ];
  let closeUsageExample = null;
  let walkthroughGate = null;
  let walkthroughDimmer = null;
  let walkthroughCallout = null;
  function positionWalkthroughGate() {
    if (!walkthroughGateActive || !walkthroughGate || !navButtons.get("example")) return;
    const rect = navButtons.get("example").getBoundingClientRect();
    walkthroughGate.style.setProperty("--spot-x", `${rect.left + rect.width / 2}px`);
    walkthroughGate.style.setProperty("--spot-y", `${rect.top + rect.height / 2}px`);
    walkthroughGate.style.setProperty("--spot-rx", `${rect.width / 2 + 12}px`);
    walkthroughGate.style.setProperty("--spot-ry", `${rect.height / 2 + 9}px`);
    const calloutWidth = Math.min(300, window.innerWidth - 32);
    walkthroughCallout.style.width = `${calloutWidth}px`;
    const calloutHeight = walkthroughCallout.offsetHeight || 118;
    let left = rect.right + 16;
    let top = rect.top + rect.height / 2 - calloutHeight / 2;
    if (window.innerWidth <= 760) {
      left = (window.innerWidth - calloutWidth) / 2;
      top = rect.top - calloutHeight - 16;
      if (top < 12) top = rect.bottom + 16;
    }
    left = Math.max(12, Math.min(left, window.innerWidth - calloutWidth - 12));
    top = Math.max(12, Math.min(top, window.innerHeight - calloutHeight - 12));
    walkthroughCallout.style.left = `${left}px`;
    walkthroughCallout.style.top = `${top}px`;
  }
  function finishWalkthroughGate() {
    walkthroughComplete = true;
    walkthroughGateActive = false;
    try { localStorage.setItem(walkthroughStorageKey, "1"); } catch {}
    walkthroughGate?._cleanup?.();
    walkthroughGate?.remove();
    walkthroughGate = null;
    walkthroughDimmer = null;
    walkthroughCallout = null;
    for (const [id, button] of navButtons) button.disabled = false;
    workspaceMain.inert = false;
    dismissExampleNudge();
    setHomeSection("workspace");
  }
  function dismissExampleNudge() {
    exampleNudge.hidden = true;
    try { sessionStorage.setItem("yipact_workspace_example_nudge_dismissed", "1"); } catch {}
  }
  function openUsageDemo() {
    closeHomeModal();
    closeUsageExample?.();
    const previousBodyOverflow = document.body.style.overflow;
    workspaceShell.inert = true;
    document.body.style.overflow = "hidden";
    const example = createUsageExample({
      el,
      icon,
      t,
      onClose: ({ completed = false } = {}) => {
        workspaceShell.inert = false;
        workspaceMain.inert = walkthroughGateActive;
        document.body.style.overflow = previousBodyOverflow;
        closeUsageExample = null;
        refreshUsageExample = null;
        if (completed) finishWalkthroughGate();
        else if (walkthroughGateActive) setHomeSection("workspace");
      },
    });
    closeUsageExample = example.close;
    refreshUsageExample = example.refresh;
    document.body.append(example.root);
    example.focus();
  }
  for (const item of navConfig) {
    const button = el("button", "workspace-nav-item");
    button.type = "button";
    button.append(icon(item.iconName), el("span", "workspace-nav-text", labels.text(item.key)));
    button.onclick = () => {
        if (walkthroughGateActive && item.id !== "example") return;
      dismissExampleNudge();
      setHomeSection(item.id);
      if (item.id === "example") openUsageDemo();
    };
    navButtons.set(item.id, button);
    workspaceNav.append(button);
  }
  const workspaceNavIndicator = el("span", "workspace-nav-indicator");
  const workspaceNavIndicatorSurface = el("span", "workspace-nav-indicator-surface");
  workspaceNavIndicator.append(workspaceNavIndicatorSurface);
  workspaceNav.prepend(workspaceNavIndicator);
  let previousIndicatorRect = null;
  let indicatorStretchAnimation = null;
  function updateWorkspaceNavIndicator({ animateStretch = false } = {}) {
    const activeButton = navButtons.get(activeHomeSection);
    if (!activeButton) return;
    const buttonRect = activeButton.getBoundingClientRect();
    const navRect = workspaceNav.getBoundingClientRect();
    if (!buttonRect.width || !buttonRect.height || !navRect.width || !navRect.height) return;
    workspaceNavIndicator.style.width = `${buttonRect.width}px`;
    workspaceNavIndicator.style.height = `${buttonRect.height}px`;
    workspaceNavIndicator.style.transform = `translate3d(${buttonRect.left - navRect.left}px, ${buttonRect.top - navRect.top}px, 0)`;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (animateStretch && previousIndicatorRect && !reducedMotion) {
      const dx = buttonRect.left - previousIndicatorRect.left;
      const dy = buttonRect.top - previousIndicatorRect.top;
      const axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      const distance = Math.abs(axis === "x" ? dx : dy);
      const stretch = Math.min(1.2, 1.08 + distance / 600);
      indicatorStretchAnimation?.cancel();
      indicatorStretchAnimation = workspaceNavIndicatorSurface.animate([
        { transform: "scale(1)" },
        { transform: axis === "x" ? `scaleX(${stretch})` : `scaleY(${stretch})`, offset: 0.58 },
        { transform: axis === "x" ? "scaleX(.94)" : "scaleY(.94)", offset: 0.82 },
        { transform: "scale(1)" },
      ], { duration: 540, easing: "cubic-bezier(.22,1.15,.36,1)" });
    }
    previousIndicatorRect = buttonRect;
  }
  window.addEventListener("resize", () => updateWorkspaceNavIndicator());

  function bindWorkspaceCardLighting(card) {
    card.addEventListener("pointermove", event => {
      if (event.pointerType === "touch") return;
      const rect = card.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      const rotateY = ((x - 0.5) * 8).toFixed(2);
      const rotateX = ((0.5 - y) * 8).toFixed(2);
      card.style.setProperty("--card-pointer-x", `${(x * 100).toFixed(2)}%`);
      card.style.setProperty("--card-pointer-y", `${(y * 100).toFixed(2)}%`);
      card.style.setProperty("--card-rotate-x", `${rotateX}deg`);
      card.style.setProperty("--card-rotate-y", `${rotateY}deg`);
    });
    card.addEventListener("pointerleave", () => {
      card.style.setProperty("--card-pointer-x", "50%");
      card.style.setProperty("--card-pointer-y", "50%");
      card.style.setProperty("--card-rotate-x", "0deg");
      card.style.setProperty("--card-rotate-y", "0deg");
    });
  }

  const exampleNudge = el("aside", "workspace-demo-nudge");
  exampleNudge.setAttribute("role", "note");
  exampleNudge.append(
    el("strong", "workspace-demo-nudge-title", labels.text("workspace.example.nudgeTitle")),
    el("p", "workspace-demo-nudge-body", labels.text("workspace.example.nudgeBody")),
  );
  const dismissNudgeButton = el("button", "workspace-demo-nudge-dismiss", labels.text("workspace.example.nudgeDismiss"));
  dismissNudgeButton.type = "button";
  dismissNudgeButton.onclick = dismissExampleNudge;
  exampleNudge.append(dismissNudgeButton);
  try {
    exampleNudge.hidden = walkthroughGateActive || sessionStorage.getItem("yipact_workspace_example_nudge_dismissed") === "1";
  } catch {
    exampleNudge.hidden = true;
  }

  const sidebarFooter = el("div", "workspace-sidebar-footer");
  const account = createAccountMenu({ openSettings, onIdentityChange, showToast });
  sidebarFooter.append(
    el("div", "workspace-sidebar-tagline", labels.text("workspace.tagline")),
    account.root,
  );
  workspaceSidebar.append(sidebarBrand, workspaceLabel, workspaceNav, exampleNudge, sidebarFooter);

  const workspaceMain = el("div", "workspace-main");
  const workspaceTopbar = el("header", "workspace-topbar");
  const workspaceTopTitle = el("div", "workspace-top-title", labels.text("workspace.nav.home"));
  const workspaceTopActions = el("div", "workspace-top-actions");
  workspaceTopActions.append(homeLangSwitcher.element);
  workspaceTopbar.append(workspaceTopTitle, workspaceTopActions);

  const workspaceContent = el("main", "workspace-content");
  const dashboardPage = el("section", "workspace-page workspace-dashboard");
  const recentPage = el("section", "workspace-page workspace-placeholder-page");
  const examplePage = el("section", "workspace-page workspace-placeholder-page");
  homePages.set("workspace", dashboardPage);
  homePages.set("recent", recentPage);
  homePages.set("example", examplePage);

  // Hero banner
  const hero = el("section", "workspace-hero");
  const heroCopy = el("div", "workspace-hero-copy");
  heroCopy.append(
    el("div", "workspace-hero-kicker", "YIPACT  /  BILINGUAL WORKSPACE"),
    el("h1", "workspace-hero-title", labels.text("home.headline")),
    el("p", "workspace-hero-description", labels.text("home.intro")),
  );
  const heroFeatures = el("div", "workspace-hero-features");
  for (const key of ["workspace.feature.language", "workspace.feature.context", "workspace.feature.terms"]) {
    heroFeatures.append(el("span", "workspace-feature-chip", labels.text(key)));
  }
  heroCopy.append(heroFeatures);
  const heroSteps = el("div", "workspace-hero-steps");
  for (const [number, key] of [["01", "workspace.step.prepare"], ["02", "workspace.step.talk"], ["03", "workspace.step.followup"]]) {
    const step = el("div", "workspace-hero-step");
    step.append(el("span", "workspace-step-number", number), labels.text(key));
    heroSteps.append(step);
  }
  hero.append(heroCopy, heroSteps);

  // Meeting entry cards preserve the existing modal-based create/join flows.
  const startSection = el("section", "workspace-start-section");
  const startHeading = el("div", "workspace-section-heading");
  startHeading.append(
    el("h2", "workspace-section-title", labels.text("workspace.start.title")),
    el("p", "workspace-section-hint", labels.text("workspace.start.hint")),
  );
  const grid = el("div", "home-actions-grid");

  const createCard = el("button", "action-card is-primary");
  createCard.type = "button";
  bindWorkspaceCardLighting(createCard);
  const cIcon = el("div", "action-card-icon");
  cIcon.append(icon("videoPlus"));
  const cArrow = el("span", "action-card-arrow");
  cArrow.append(icon("arrowRight"));
  createCard.append(
    cIcon,
    cArrow,
    el("div", "action-card-title", labels.text("home.create")),
    el("div", "action-card-desc", labels.text("home.createHint")),
    el("span", "workspace-card-action", labels.text("workspace.start.createAction")),
  );
  createCard.onclick = () => openCreateMeetingModal();

  const joinCard = el("button", "action-card is-secondary");
  joinCard.type = "button";
  bindWorkspaceCardLighting(joinCard);
  const jIcon = el("div", "action-card-icon");
  jIcon.append(icon("keypad"));
  const jArrow = el("span", "action-card-arrow");
  jArrow.append(icon("arrowRight"));
  joinCard.append(
    jIcon,
    jArrow,
    el("div", "action-card-title", labels.text("home.join")),
    el("div", "action-card-desc", labels.text("home.joinHint")),
    el("span", "workspace-card-action", labels.text("workspace.start.joinAction")),
  );
  joinCard.onclick = () => openJoinMeetingModal();
  grid.append(createCard, joinCard);
  const singleDeviceTip = el("aside", "workspace-single-device-tip");
  singleDeviceTip.setAttribute("role", "note");
  const singleDeviceTipIcon = el("span", "workspace-single-device-tip-icon");
  singleDeviceTipIcon.append(icon("info"));
  const singleDeviceTipCopy = el("div", "workspace-single-device-tip-copy");
  singleDeviceTipCopy.append(
    el("strong", "workspace-single-device-tip-title", labels.text("workspace.singleDevice.title")),
    el("p", "workspace-single-device-tip-body", labels.text("workspace.singleDevice.body")),
  );
  singleDeviceTip.append(singleDeviceTipIcon, singleDeviceTipCopy);
  startSection.append(startHeading, grid, singleDeviceTip);

  const history = createHistory({ openLogin: () => account.open(), enterMeeting: onEnterMeeting, showToast });
  const recentSection = el("section", "workspace-recent-section");
  const recentHeading = el("div", "workspace-section-heading workspace-recent-heading");
  const recentHeadingCopy = el("div", "");
  recentHeadingCopy.append(
    el("h2", "workspace-section-title", labels.text("workspace.recent.title")),
    el("p", "workspace-section-hint", labels.text("workspace.recent.subtitle")),
  );
  const viewAllButton = el("button", "workspace-text-button");
  viewAllButton.type = "button";
  viewAllButton.append(labels.text("workspace.recent.viewAll"), icon("arrowRight"));
  viewAllButton.onclick = () => setHomeSection("recent");
  recentHeading.append(recentHeadingCopy, viewAllButton);
  recentSection.append(recentHeading, history.preview);
  dashboardPage.append(hero, startSection, recentSection);

  recentPage.append(
    el("div", "workspace-page-eyebrow", labels.text("workspace.label")),
    el("h1", "workspace-page-title", labels.text("workspace.nav.recent")),
    el("p", "workspace-page-description", labels.text("workspace.recent.pageIntro")),
    history.full,
  );
  examplePage.append(
    el("div", "workspace-page-eyebrow", labels.text("workspace.label")),
    el("h1", "workspace-page-title", labels.text("workspace.nav.example")),
    el("p", "workspace-page-description", labels.text("workspace.example.pageIntro")),
    el("div", "workspace-example-local-note", labels.text("workspace.example.localNote")),
  );
  const launchExampleButton = el("button", "workspace-demo-launch");
  launchExampleButton.type = "button";
  launchExampleButton.append(icon("sparkles"), el("span", "", labels.text("workspace.example.launch")), icon("arrowRight"));
  launchExampleButton.onclick = openUsageDemo;
  examplePage.append(launchExampleButton);
  workspaceContent.append(dashboardPage, recentPage, examplePage);
  workspaceMain.append(workspaceTopbar, workspaceContent);
  workspaceShell.append(workspaceSidebar, workspaceMain);
  homeEl.replaceChildren(workspaceShell);

  function setHomeSection(section) {
    if (!homePages.has(section)) return;
    const sectionChanged = activeHomeSection !== section;
    activeHomeSection = section;
    for (const [id, page] of homePages) page.hidden = id !== section;
    for (const [id, button] of navButtons) {
      const active = id === section;
      button.classList.toggle("is-active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    updateWorkspaceNavIndicator({ animateStretch: sectionChanged });
    requestAnimationFrame(() => updateWorkspaceNavIndicator());
    workspaceTopTitle.textContent = t(navConfig.find(item => item.id === section)?.key || "workspace.nav.home");
    workspaceContent.scrollTop = 0;
    if (section === "recent" && sectionChanged) {
      if (store.accountReady && !store.user) account.open();
      else if (store.user) history.refresh();
    }
  }
  setHomeSection(activeHomeSection);

  if (walkthroughGateActive) {
    walkthroughGate = el("div", "workspace-first-run-gate");
    walkthroughGate.setAttribute("aria-hidden", "false");
    walkthroughDimmer = el("div", "workspace-first-run-dimmer");
    walkthroughDimmer.setAttribute("aria-hidden", "true");
    walkthroughCallout = el("aside", "workspace-first-run-callout");
    walkthroughCallout.id = "workspace-first-run-callout";
    walkthroughCallout.setAttribute("role", "note");
    walkthroughCallout.append(
      el("strong", "workspace-first-run-title", labels.text("workspace.example.firstRunTitle")),
      el("p", "workspace-first-run-body", labels.text("workspace.example.firstRunBody")),
    );
    const skip = el("button", "workspace-text-button", labels.text("auth.skipTour"));
    skip.type = "button";
    skip.onclick = finishWalkthroughGate;
    walkthroughCallout.append(skip);
    walkthroughGate.append(walkthroughDimmer, walkthroughCallout);
    document.body.append(walkthroughGate);
    for (const [id, button] of navButtons) button.disabled = id !== "example";
    workspaceMain.inert = true;
    navButtons.get("example").classList.add("is-spotlight");
    navButtons.get("example").setAttribute("aria-describedby", walkthroughCallout.id);
    requestAnimationFrame(positionWalkthroughGate);
    navButtons.get("example").focus();
    window.addEventListener("resize", positionWalkthroughGate);
    const onWalkthroughGateScroll = () => positionWalkthroughGate();
    window.addEventListener("scroll", onWalkthroughGateScroll, true);
    walkthroughGate._cleanup = () => {
      window.removeEventListener("resize", positionWalkthroughGate);
      window.removeEventListener("scroll", onWalkthroughGateScroll, true);
      navButtons.get("example")?.classList.remove("is-spotlight");
      navButtons.get("example")?.removeAttribute("aria-describedby");
    };
  }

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
    const meeting = store.meeting;
    if (!files.length || !meeting) return;
    waitAddDocBtn.disabled = true;
    for (const file of files) {
      try {
        if (!sameMeetingRound(meeting, store.meeting)) break;
        const doc = await uploadDocument(file, meeting);
        if (!sameMeetingRound(meeting, store.meeting)) break;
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
    store.leavingCode = code;
    leaveWaitBtn.disabled = true;
    try {
      if (code) await leaveMeeting(store.meeting);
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

  function addGuestNotice(body, labels) {
    if (store.user) return;
    const note = el("div", "history-guest-note");
    const login = el("button", "workspace-text-button", labels.text("auth.login"));
    login.type = "button";
    login.onclick = () => { closeHomeModal(); account.open(); };
    note.append(el("span", "", labels.text("history.guestNotice")), login);
    body.append(note);
  }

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
    addGuestNotice(body, labels);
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

    addGuestNotice(body, labels);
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
      history.render();
    }
    if (topic === "account" || topic === "locale") account.sync();
    if (topic === "account" || (topic === "view" && store.view === "home")) history.refresh();
    if (topic === "view" && store.view !== "home") history.suspend();
    if (walkthroughGate) walkthroughGate.hidden = store.view !== "home";
    homeLangSwitcher.sync();
    workspaceTopTitle.textContent = t(navConfig.find((item) => item.id === activeHomeSection)?.key || "workspace.nav.home");
    refreshUsageExample?.();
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
                  if (d.doc_id) await deleteDocument(d.doc_id, meeting);
                  if (!sameMeetingRound(meeting, store.meeting)) return;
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
