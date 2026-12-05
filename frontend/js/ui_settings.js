/**
 * 译拍即合 Yipact v2 — Two-Level Apple-Style Settings Modal
 *
 * Level 1 Overview (Language moved to standalone switcher!):
 *   1. Theme Appearance: Light / Dark / System segmented control
 *   2. Personal Translation Model: Drill-down -> Level 2 LLM API config
 *   3. Feedback: Drill-down -> Level 2 Feedback form (POST /api/feedback)
 */

import { createLocaleBindings, t } from "./i18n.js";
import { submitFeedback, updateLlm } from "./api.js";
import { el, icon } from "./icons.js";
import {
  modelSummaryText,
  setAccentColor,
  setProfile,
  setThemeMode,
  store,
} from "./state.js";

let activeBackdrop = null;
let refreshLabels = null;
export function refreshSettingsLocale() {
  refreshLabels?.();
}
let keydownHandler = null;

export function closeSettingsModal() {
  refreshLabels = null;
  if (keydownHandler) {
    document.removeEventListener("keydown", keydownHandler);
    keydownHandler = null;
  }
  if (activeBackdrop) {
    activeBackdrop.remove();
    activeBackdrop = null;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function openSettingsModal({
  level = 1,
  panel = "",
  hint = "",
  showToast,
} = {}) {
  closeSettingsModal();
  const labels = createLocaleBindings();

  const initialSubpanel =
    panel === "feedback"
      ? "feedback"
      : panel === "llm" || level === 2
        ? "llm"
        : "";

  const backdrop = el("div", "modal-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  labels.bind(backdrop, "ariaLabel", "ui.settings");

  const sheet = el("div", "modal-sheet is-narrow");
  const viewport = el("div", "settings-viewport");
  const track = el(
    "div",
    "settings-track" + (initialSubpanel ? " is-level-2" : ""),
  );

  /* ==================== LEVEL 1: Settings Overview ==================== */
  const panel1 = el("div", "settings-panel");

  const head1 = el("div", "modal-header");
  const titleGroup1 = el("div", "modal-title-group");
  titleGroup1.append(el("h2", "modal-title", labels.text("ui.settings")));
  const closeBtn1 = el("button", "btn-icon");
  closeBtn1.type = "button";
  labels.bind(closeBtn1, "ariaLabel", "ui.close");
  closeBtn1.append(icon("x"));
  closeBtn1.onclick = closeSettingsModal;
  head1.append(titleGroup1, closeBtn1);

  const body1 = el("div", "modal-body");

  // Block 1: Theme Appearance Segmented Switcher
  const themeWrap = el("div");
  themeWrap.append(el("div", "settings-section-label", labels.text("settings.appearance")));

  const themeCard = el("div", "settings-card");
  const segControl = el("div", "segmented-control");
  segControl.setAttribute("role", "radiogroup");
  labels.bind(segControl, "ariaLabel", "settings.appearance");

  const themeOptions = [
    { value: "light", label: labels.text("theme.light"), iconName: "sun" },
    { value: "dark", label: labels.text("theme.dark"), iconName: "moon" },
    { value: "system", label: labels.text("theme.system"), iconName: "monitor" },
  ];

  const themeButtons = [];
  function syncThemeButtons() {
    for (const item of themeButtons) {
      const active = store.themeMode === item.value;
      item.btn.classList.toggle("is-active", active);
      item.btn.setAttribute("aria-checked", active ? "true" : "false");
    }
  }

  for (const opt of themeOptions) {
    const btn = el("button", "segmented-option");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.append(icon(opt.iconName), el("span", "", opt.label));
    btn.onclick = () => {
      setThemeMode(opt.value);
      syncThemeButtons();
    };
    themeButtons.push({ value: opt.value, btn });
    segControl.append(btn);
  }
  syncThemeButtons();
  themeCard.append(segControl);
  themeWrap.append(themeCard);

  const colorToneWrap = el("div", "settings-color-tone-wrap");
  colorToneWrap.append(el("div", "settings-section-label", labels.text("settings.colorTone")));
  const colorToneCard = el("div", "settings-card");
  const colorToneOptions = el("div", "settings-color-tone-options");
  colorToneOptions.setAttribute("role", "radiogroup");
  labels.bind(colorToneOptions, "ariaLabel", "settings.colorTone");
  const accentOptions = [
    { value: "ocean", label: labels.text("theme.ocean"), color: "#4C9DC8" },
    { value: "blue", label: labels.text("theme.royalBlue"), color: "#2448DB" },
  ];
  const accentButtons = [];
  function syncAccentButtons() {
    for (const item of accentButtons) {
      const active = store.accentColor === item.value;
      item.btn.classList.toggle("is-active", active);
      item.btn.setAttribute("aria-checked", active ? "true" : "false");
    }
  }
  for (const option of accentOptions) {
    const button = el("button", "settings-color-tone-option");
    button.type = "button";
    button.setAttribute("role", "radio");
    const swatch = el("span", "settings-color-tone-swatch");
    swatch.style.setProperty("--tone-swatch", option.color);
    swatch.setAttribute("aria-hidden", "true");
    const label = el("span", "settings-color-tone-label");
    label.append(el("span", "", option.label), el("code", "settings-color-tone-hex", option.color));
    button.append(swatch, label);
    button.onclick = () => {
      setAccentColor(option.value);
      syncAccentButtons();
    };
    accentButtons.push({ value: option.value, btn: button });
    colorToneOptions.append(button);
  }
  syncAccentButtons();
  colorToneCard.append(colorToneOptions);
  colorToneWrap.append(colorToneCard);

  // Block 2: Personal Translation Model Drill-Down Row
  const modelWrap = el("div");

  const llmRow = el("button", "settings-drill-row");
  llmRow.type = "button";

  const llmLeft = el("div", "drill-row-left");
  const llmIcon = el("span", "drill-row-icon");
  llmIcon.append(icon("cpu"));
  const llmText = el("div", "drill-row-text");
  const llmTitle = el("div", "drill-row-title", labels.text("settings.model"));
  const llmSub = el("div", "drill-row-sub", modelSummaryText(store.profile.llm));
  llmText.append(llmTitle, llmSub);
  llmLeft.append(llmIcon, llmText);

  const llmRight = el("div", "drill-row-right");
  const statusPill = el(
    "span",
    "model-status-pill " + (store.profile.llm?.configured ? "is-ready" : "is-warn"),
    store.profile.llm?.configured ? t("file.ready") : t("settings.setup"),
  );
  llmRight.append(statusPill, icon("chevronRight"));
  llmRow.append(llmLeft, llmRight);
  modelWrap.append(llmRow);

  // Block 3: Feedback Drill-Down Row
  const fbWrap = el("div");

  const fbRow = el("button", "settings-drill-row");
  fbRow.type = "button";

  const fbLeft = el("div", "drill-row-left");
  const fbIcon = el("span", "drill-row-icon is-feedback");
  fbIcon.append(icon("feedback"));
  const fbText = el("div", "drill-row-text");
  fbText.append(
    el("div", "drill-row-title", labels.text("settings.feedback")),
  );
  fbLeft.append(fbIcon, fbText);

  const fbRight = el("div", "drill-row-right");
  fbRight.append(icon("chevronRight"));
  fbRow.append(fbLeft, fbRight);
  fbWrap.append(fbRow);

  body1.append(themeWrap, colorToneWrap, modelWrap, fbWrap);
  panel1.append(head1, body1);

  /* ==================== LEVEL 2 Container (LLM OR Feedback) ==================== */
  const panel2 = el("div", "settings-panel");

  const head2 = el("div", "modal-header");
  const titleGroup2 = el("div", "modal-title-group");
  const backBtn = el("button", "settings-back-btn");
  backBtn.type = "button";
  backBtn.append(icon("chevronLeft"), el("span", "", labels.text("settings.back")));
  backBtn.onclick = () => {
    track.classList.remove("is-level-2");
    llmErrorBox.hidden = true;
    fbErrorBox.hidden = true;
  };
  titleGroup2.append(backBtn);

  const title2 = el("h2", "modal-title", labels.text("settings.model"));
  const closeBtn2 = el("button", "btn-icon");
  closeBtn2.type = "button";
  labels.bind(closeBtn2, "ariaLabel", "ui.close");
  closeBtn2.append(icon("x"));
  closeBtn2.onclick = closeSettingsModal;
  head2.append(titleGroup2, title2, closeBtn2);

  /* ---------- Level 2A: LLM API Configuration Subpanel ---------- */
  const llmForm = el("form", "settings-subpanel");
  const llmBody = el("div", "modal-body");

  const llmInfo = el("div", "settings-info-note");
  llmInfo.append(
    icon("sparkles"),
    el(
      "span",
      "",
      hint ||
        labels.text("settings.scope"),
    ),
  );

  const baseUrlGroup = el("div", "field-group");
  const baseUrlLabel = el("label", "field-label");
  baseUrlLabel.append(
    el("span", "", labels.text("settings.endpoint")),
    el("span", "field-hint", labels.text("settings.compatible")),
  );
  const baseUrlInput = el("input", "input");
  baseUrlInput.id = "settings-baseUrlInput";
  baseUrlLabel.htmlFor = baseUrlInput.id;
  baseUrlInput.type = "url";
  baseUrlInput.placeholder = "https://api.deepseek.com/v1";
  baseUrlInput.spellcheck = false;
  baseUrlInput.required = true;
  baseUrlGroup.append(baseUrlLabel, baseUrlInput);

  const modelGroup = el("div", "field-group");
  const modelLabel = el("label", "field-label");
  modelLabel.append(el("span", "", labels.text("settings.modelName")));
  const modelInput = el("input", "input");
  modelInput.id = "settings-modelInput";
  modelLabel.htmlFor = modelInput.id;
  modelInput.type = "text";
  modelInput.placeholder = "deepseek-chat";
  modelInput.spellcheck = false;
  modelInput.required = true;
  modelGroup.append(modelLabel, modelInput);

  const keyGroup = el("div", "field-group");
  const keyLabel = el("label", "field-label");
  keyLabel.append(
    el("span", "", labels.text("settings.key")),
  );
  const keyWrap = el("div", "password-wrap");
  const keyInput = el("input", "input");
  keyInput.id = "settings-keyInput";
  keyLabel.htmlFor = keyInput.id;
  keyInput.type = "password";
  keyInput.autocomplete = "off";
  keyInput.spellcheck = false;
  const eyeBtn = el("button", "password-toggle");
  eyeBtn.type = "button";
  labels.bind(eyeBtn, "ariaLabel", "settings.toggleKey");
  eyeBtn.append(icon("eye"));
  eyeBtn.onclick = () => {
    const showing = keyInput.type === "text";
    keyInput.type = showing ? "password" : "text";
    eyeBtn.replaceChildren(icon(showing ? "eye" : "eyeOff"));
  };
  keyWrap.append(keyInput, eyeBtn);
  keyGroup.append(keyLabel, keyWrap);

  const llmErrorBox = el("p", "modal-error");
  llmErrorBox.hidden = true;
  llmErrorBox.setAttribute("role", "alert");

  llmBody.append(llmInfo, baseUrlGroup, modelGroup, keyGroup, llmErrorBox);

  const llmFooter = el("div", "modal-footer settings-footer-between");
  const resetBtn = el("button", "btn btn-ghost btn-sm", labels.text("settings.reset"));
  resetBtn.type = "button";
  const saveBtn = el("button", "btn btn-primary btn-sm", labels.text("settings.save"));
  saveBtn.type = "submit";
  llmFooter.append(resetBtn, saveBtn);
  llmForm.append(llmBody, llmFooter);

  function syncLlmFields() {
    const llm = store.profile.llm || {};
    baseUrlInput.value = llm.base_url || "";
    modelInput.value = llm.model || "";
    keyInput.value = "";
    keyInput.placeholder = llm.has_key
      ? t("settings.keepKey")
      : t("settings.key");
    llmSub.textContent = modelSummaryText(llm);
    statusPill.textContent = llm.configured ? t("file.ready") : t("settings.setup");
    statusPill.className =
      "model-status-pill " + (llm.configured ? "is-ready" : "is-warn");
  }
  syncLlmFields();

  resetBtn.onclick = async () => {
    resetBtn.disabled = true;
    saveBtn.disabled = true;
    llmErrorBox.hidden = true;
    try {
      const updated = await updateLlm({ use_default: true });
      await setProfile(updated);
      syncLlmFields();
      showToast?.(t("settings.saved"), "success");
    } catch (err) {
      llmErrorBox.textContent = err.message || t("error.request");
      llmErrorBox.hidden = false;
    } finally {
      resetBtn.disabled = false;
      saveBtn.disabled = false;
    }
  };

  llmForm.onsubmit = async (event) => {
    event.preventDefault();
    const base_url = baseUrlInput.value.trim();
    const model = modelInput.value.trim();
    const api_key = keyInput.value.trim();

    if (!base_url || !model) {
      llmErrorBox.textContent = t("settings.modelRequired");
      llmErrorBox.hidden = false;
      return;
    }

    resetBtn.disabled = true;
    saveBtn.disabled = true;
    llmErrorBox.hidden = true;
    try {
      const payload = { base_url, model };
      if (api_key) payload.api_key = api_key;
      const updated = await updateLlm(payload);
      await setProfile(updated);
      syncLlmFields();
      showToast?.(t("settings.saved"), "success");
      track.classList.remove("is-level-2");
    } catch (err) {
      llmErrorBox.textContent = err.message || t("error.request");
      llmErrorBox.hidden = false;
    } finally {
      resetBtn.disabled = false;
      saveBtn.disabled = false;
    }
  };

  /* ---------- Level 2B: Feedback Subpanel ---------- */
  const fbForm = el("form", "settings-subpanel");
  const fbBody = el("div", "modal-body");

  const fbSuccessBox = el("div", "feedback-success-banner");
  fbSuccessBox.hidden = true;
  fbSuccessBox.append(
    icon("checkCircle"),
    el("span", "", labels.text("settings.thanks")),
  );

  const fbContentGroup = el("div", "field-group");
  const fbContentLabel = el("label", "field-label");
  const fbCharCount = el("span", "feedback-char-count", "0 / 4000");
  fbContentLabel.append(el("span", "", labels.text("settings.feedbackText")), fbCharCount);

  const fbTextarea = el("textarea", "textarea");
  fbTextarea.id = "settings-fbTextarea";
  fbContentLabel.htmlFor = fbTextarea.id;
  fbTextarea.maxLength = 4000;
  fbTextarea.required = true;
  fbTextarea.oninput = () => {
    const len = fbTextarea.value.length;
    fbCharCount.textContent = `${len} / 4000`;
    fbCharCount.classList.toggle("is-limit", len >= 3900);
    fbErrorBox.hidden = true;
  };
  fbContentGroup.append(fbContentLabel, fbTextarea);

  const fbEmailGroup = el("div", "field-group");
  const fbEmailLabel = el("label", "field-label");
  fbEmailLabel.append(
    el("span", "", labels.text("settings.email")),
  );
  const fbEmailInput = el("input", "input");
  fbEmailInput.id = "settings-fbEmailInput";
  fbEmailLabel.htmlFor = fbEmailInput.id;
  fbEmailInput.type = "email";
  fbEmailInput.maxLength = 254;
  fbEmailInput.placeholder = "name@company.com";
  fbEmailInput.required = true;
  fbEmailInput.oninput = () => {
    fbErrorBox.hidden = true;
  };
  fbEmailGroup.append(fbEmailLabel, fbEmailInput);

  const fbErrorBox = el("p", "modal-error");
  fbErrorBox.hidden = true;
  fbErrorBox.setAttribute("role", "alert");

  fbBody.append(fbSuccessBox, fbContentGroup, fbEmailGroup, fbErrorBox);

  const fbFooter = el("div", "modal-footer");
  const fbSubmitBtn = el("button", "btn btn-primary btn-sm", labels.text("settings.submit"));
  fbSubmitBtn.type = "submit";
  fbFooter.append(fbSubmitBtn);
  fbForm.append(fbBody, fbFooter);

  fbForm.onsubmit = async (event) => {
    event.preventDefault();
    const content = fbTextarea.value.trim();
    const email = fbEmailInput.value.trim();

    if (!content) {
      fbErrorBox.textContent = t("settings.feedbackText");
      fbErrorBox.hidden = false;
      fbTextarea.focus();
      return;
    }
    if (!EMAIL_RE.test(email)) {
      fbErrorBox.textContent = t("settings.emailInvalid");
      fbErrorBox.hidden = false;
      fbEmailInput.focus();
      return;
    }

    fbSubmitBtn.disabled = true;
    fbSubmitBtn.textContent = t("settings.sending");
    fbErrorBox.hidden = true;
    fbSuccessBox.hidden = true;

    try {
      await submitFeedback({
        content,
        email,
        meta: {
          page: store.view,
          theme: store.themeMode,
          accent_color: store.accentColor,
          language: store.profile.language,
        },
      });
      fbTextarea.value = "";
      fbEmailInput.value = "";
      fbCharCount.textContent = "0 / 4000";
      fbCharCount.classList.remove("is-limit");
      fbSuccessBox.hidden = false;
    } catch (err) {
      fbErrorBox.textContent = err.message || t("error.request");
      fbErrorBox.hidden = false;
    } finally {
      fbSubmitBtn.disabled = false;
      fbSubmitBtn.textContent = t("settings.submit");
    }
  };

  function showSubpanel(name, focus = true) {
    const isFb = name === "feedback";
    title2.textContent = t(isFb ? "settings.feedback" : "settings.model");
    llmForm.hidden = isFb;
    fbForm.hidden = !isFb;
    llmErrorBox.hidden = true;
    fbErrorBox.hidden = true;
    if (isFb) fbSuccessBox.hidden = true;
    track.classList.add("is-level-2");
    if (focus) {
      setTimeout(() => (isFb ? fbTextarea : baseUrlInput).focus(), 200);
    }
  }

  llmRow.onclick = () => showSubpanel("llm", true);
  fbRow.onclick = () => showSubpanel("feedback", true);

  if (initialSubpanel) {
    showSubpanel(initialSubpanel, false);
  } else {
    llmForm.hidden = false;
    fbForm.hidden = true;
  }

  panel2.append(head2, llmForm, fbForm);
  track.append(panel1, panel2);
  viewport.append(track);
  sheet.append(viewport);
  backdrop.append(sheet);

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeSettingsModal();
  });

  keydownHandler = (e) => {
    if (e.key === "Escape") {
      if (track.classList.contains("is-level-2")) {
        track.classList.remove("is-level-2");
      } else {
        closeSettingsModal();
      }
    }
  };
  document.addEventListener("keydown", keydownHandler);

  document.body.append(backdrop);
  activeBackdrop = backdrop;
  refreshLabels = () => {
    labels.refresh();
    title2.textContent = t(fbForm.hidden ? "settings.model" : "settings.feedback");
    llmSub.textContent = modelSummaryText(store.profile.llm);
    statusPill.textContent = t(store.profile.llm?.configured ? "file.ready" : "settings.setup");
    keyInput.placeholder = t(store.profile.llm?.has_key ? "settings.keepKey" : "settings.key");
    fbSubmitBtn.textContent = t(fbSubmitBtn.disabled ? "settings.sending" : "settings.submit");
  };

  if (initialSubpanel === "llm") {
    setTimeout(() => baseUrlInput.focus(), 160);
  } else if (initialSubpanel === "feedback") {
    setTimeout(() => fbTextarea.focus(), 160);
  }
}
