/**
 * 译拍即合 Yipact v2 — Standalone Language Switcher Button & Apple-Style Popover
 * Reused across Home topbar, Waiting Room topbar, and Chat Right-Column toolbar.
 */

import { loadLocale, t } from "./i18n.js";
import { updateLanguage } from "./api.js";
import { el, icon } from "./icons.js";
import { langGlyph, langLabel, setProfile, store } from "./state.js";

let activePopover = null;
let activeTrigger = null;
let outsideClickHandler = null;
let keydownHandler = null;
let resizeHandler = null;

export function closeLanguagePopover() {
  if (outsideClickHandler) {
    document.removeEventListener("pointerdown", outsideClickHandler, true);
    outsideClickHandler = null;
  }
  if (keydownHandler) {
    document.removeEventListener("keydown", keydownHandler);
    keydownHandler = null;
  }
  if (resizeHandler) {
    window.removeEventListener("resize", resizeHandler);
    resizeHandler = null;
  }
  if (activeTrigger) {
    activeTrigger.classList.remove("is-open");
    activeTrigger.setAttribute("aria-expanded", "false");
    activeTrigger = null;
  }
  if (activePopover) {
    activePopover.remove();
    activePopover = null;
  }
}

function positionPopover(popover, trigger) {
  const rect = trigger.getBoundingClientRect();
  const popW = popover.offsetWidth || 216;
  const popH = popover.offsetHeight || 280;

  let left = rect.right - popW;
  if (left < 10) left = rect.left;
  left = Math.max(10, Math.min(window.innerWidth - popW - 10, left));

  let top = rect.bottom + 8;
  if (top + popH > window.innerHeight - 10 && rect.top - popH - 8 > 10) {
    top = rect.top - popH - 8;
  }

  popover.style.left = `${left}px`;
  popover.style.top = `${top}px`;
}

export async function changeLanguage(code) {
  await loadLocale(code);
  await setProfile(await updateLanguage(code, store.meeting));
}

export function createLanguageButton({
  showToast,
  compact = false,
} = {}) {
  const btn = el("button", "lang-trigger-btn");
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");

  const globeIcon = icon("globe", "lang-globe-icon");
  const labelSpan = el("span", "lang-trigger-label", langLabel(store.profile.language));
  const chevIcon = icon("chevronDown", "lang-chev-icon");

  btn.append(globeIcon, labelSpan, chevIcon);
  if (compact) {
    btn.classList.add("is-compact");
  }

  function sync() {
    const code = store.meeting?.me?.language || store.profile.language || "zh";
    labelSpan.textContent = store.languages[code] || langLabel(code);
    btn.title = t("ui.chooseLanguage");
    btn.setAttribute("aria-label", btn.title + " · " + labelSpan.textContent);
  }

  let returnFocus = null;
  btn.addEventListener("pointerdown", () => {
    const active = document.activeElement;
    returnFocus = active?.matches("input:not([type=button]), textarea, [contenteditable=true]") ? active : null;
  });
  btn.onclick = (e) => {
    e.stopPropagation();
    if (activeTrigger === btn && activePopover) {
      closeLanguagePopover();
      return;
    }

    closeLanguagePopover();

    const popover = el("div", "lang-popover");
    popover.setAttribute("role", "listbox");
    popover.setAttribute("aria-label", t("ui.chooseLanguage"));
    popover.append(el("div", "lang-popover-head", t("ui.language")));

    const currentCode =
      store.meeting?.me?.language || store.profile.language || "zh";

    for (const [code, label] of Object.entries(store.languages)) {
      const selected = code === currentCode;
      const item = el(
        "button",
        "lang-popover-item" + (selected ? " is-selected" : ""),
      );
      item.type = "button";
      item.lang = code;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", selected ? "true" : "false");

      const left = el("span", "lang-item-left");
      left.append(
        el("span", "lang-item-glyph", langGlyph(code)),
        el("span", "", label),
      );
      item.append(left);
      if (selected) {
        item.append(icon("check"));
      }

      item.onclick = async () => {
        if (code === currentCode) {
          closeLanguagePopover();
          return;
        }
        closeLanguagePopover();
        btn.disabled = true;
        try {
          await changeLanguage(code);
        } catch (err) {
          showToast?.(err.message || t("error.request"), "error");
        } finally {
          btn.disabled = false;
          (returnFocus?.isConnected ? returnFocus : btn).focus({preventScroll: true});
          returnFocus = null;
        }
      };

      popover.append(item);
    }

    document.body.append(popover);
    activePopover = popover;
    activeTrigger = btn;
    btn.classList.add("is-open");
    btn.setAttribute("aria-expanded", "true");
    positionPopover(popover, btn);
    popover.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });

    outsideClickHandler = (evt) => {
      if (
        !popover.contains(evt.target) &&
        !btn.contains(evt.target)
      ) {
        closeLanguagePopover();
      }
    };
    keydownHandler = (evt) => {
      if (evt.key === "Escape") {
        closeLanguagePopover();
        btn.focus();
        return;
      }
      const options = [...popover.querySelectorAll('[role="option"]')];
      const index = options.indexOf(document.activeElement);
      const step = {ArrowDown: 1, ArrowUp: -1}[evt.key];
      if (step) {
        evt.preventDefault();
        options[(index + step + options.length) % options.length]?.focus();
      }
    };
    resizeHandler = () => {
      if (activePopover && activeTrigger) {
        positionPopover(activePopover, activeTrigger);
      }
    };

    document.addEventListener("pointerdown", outsideClickHandler, true);
    document.addEventListener("keydown", keydownHandler);
    window.addEventListener("resize", resizeHandler);
  };

  sync();
  return { element: btn, sync };
}
