import { t } from "./i18n.js";

const DESKTOP = window.matchMedia("(min-width: 960px)");

// Grid tracks use pixels while visible. Store a ratio so a larger window can
// restore the user's preferred split even after a smaller one clamps it.
export function workspaceSplitter(container, primary, axis) {
  const vertical = axis === "left";
  const initial = vertical ? 0.6 : 0.5;
  const primaryMin = vertical ? 380 : 150;
  const secondaryMin = vertical ? 320 : 190;
  const storageKey = `yipact_split_${axis}_ratio`;
  const dimension = vertical ? "clientWidth" : "clientHeight";
  const coordinate = vertical ? "clientX" : "clientY";
  const edge = vertical ? "left" : "top";
  const sizeVariable = `--workspace-${axis}`;
  const handle = document.createElement("div");
  handle.className = `workspace-splitter splitter-${axis}`;
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
  handle.setAttribute("aria-controls", primary.id);

  let ratio = initial;
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (saved > 0 && saved < 1) ratio = saved;
  } catch { /* Private browsing can disable storage. */ }

  function save() {
    try { localStorage.setItem(storageKey, String(ratio)); } catch { /* Volatile preference. */ }
  }

  function measure() {
    return container[dimension] - handle[dimension];
  }

  function clamp(value, available) {
    return Math.max(primaryMin, Math.min(available - secondaryMin, value));
  }

  function render() {
    handle.setAttribute("aria-label", t(vertical ? "chat.splitWidth" : "chat.splitHeight"));
    const available = measure();
    if (!DESKTOP.matches || available < primaryMin + secondaryMin) return;
    const size = clamp(ratio * available, available);
    container.style.setProperty(sizeVariable, `${size}px`);
    handle.setAttribute("aria-valuemin", Math.round(primaryMin * 100 / available));
    handle.setAttribute("aria-valuemax", Math.round((available - secondaryMin) * 100 / available));
    handle.setAttribute("aria-valuenow", Math.round(size * 100 / available));
    handle.setAttribute("aria-valuetext", t("chat.pixels", { count: Math.round(size) }));
  }

  let pointer = null;
  let offset = 0;
  const dragClass = `dragging-split-${axis}`;
  handle.addEventListener("pointerdown", (event) => {
    if (!DESKTOP.matches || !event.isPrimary || event.button !== 0) return;
    pointer = event.pointerId;
    offset = event[coordinate] - handle.getBoundingClientRect()[edge];
    handle.setPointerCapture(pointer);
    document.body.classList.add(dragClass);
    handle.focus({ preventScroll: true });
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (pointer !== event.pointerId || !DESKTOP.matches) return;
    const available = measure();
    if (available < primaryMin + secondaryMin) return;
    const position = event[coordinate] - container.getBoundingClientRect()[edge] - offset;
    const fromEnd = vertical && getComputedStyle(container).direction === "rtl";
    ratio = clamp(fromEnd ? available - position : position, available) / available;
    render();
  });
  function finish(event) {
    if (pointer !== event.pointerId) return;
    pointer = null;
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    document.body.classList.remove(dragClass);
    save();
  }
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
  handle.addEventListener("dblclick", () => {
    ratio = initial;
    render();
    save();
  });
  handle.addEventListener("keydown", (event) => {
    const available = measure();
    if (!DESKTOP.matches || available < primaryMin + secondaryMin) return;
    const size = clamp(ratio * available, available);
    const fromEnd = vertical && getComputedStyle(container).direction === "rtl";
    const step = (event.shiftKey ? 48 : 12) * (fromEnd ? -1 : 1);
    switch (event.key) {
      case vertical ? "ArrowLeft" : "ArrowUp": ratio = clamp(size - step, available) / available; break;
      case vertical ? "ArrowRight" : "ArrowDown": ratio = clamp(size + step, available) / available; break;
      case "Home": ratio = primaryMin / available; break;
      case "End": ratio = (available - secondaryMin) / available; break;
      case "Enter": ratio = initial; break;
      default: return;
    }
    event.preventDefault();
    render();
    save();
  });
  new ResizeObserver(render).observe(container);
  DESKTOP.addEventListener("change", render);
  handle.refreshLocale = render;
  render();
  return handle;
}
