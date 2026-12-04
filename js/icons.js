/**
 * 译拍即合 Yipact v2 — Inline SVG Icons & Brand Mark
 * Zero CDN dependency, crisp geometric 1.8px stroke icons with default width/height.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_PATHS = {
  plus: ["M12 5v14", "M5 12h14"],
  videoPlus: [
    "M15 10l4.55-2.28A1 1 0 0 1 21 8.62v6.76a1 1 0 0 1-1.45.9L15 14",
    "M3 8a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    "M9 9.5v5",
    "M6.5 12h5",
  ],
  keypad: [
    "M5 6h2v2H5z",
    "M11 6h2v2h-2z",
    "M17 6h2v2h-2z",
    "M5 11h2v2H5z",
    "M11 11h2v2h-2z",
    "M17 11h2v2h-2z",
    "M11 16h2v2h-2z",
  ],
  settings: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  ],
  globe: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M2 12h20",
    "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
  ],
  cpu: [
    "M7 7h10v10H7z",
    "M9 2v3",
    "M15 2v3",
    "M9 19v3",
    "M15 19v3",
    "M2 9h3",
    "M2 15h3",
    "M19 9h3",
    "M19 15h3",
  ],
  chevronRight: ["M9 18l6-6-6-6"],
  chevronLeft: ["M15 18l-6-6 6-6"],
  chevronDown: ["M6 9l6 6 6-6"],
  arrowRight: ["M5 12h14", "M13 6l6 6-6 6"],
  x: ["M18 6L6 18", "M6 6l12 12"],
  copy: [
    "M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1",
  ],
  check: ["M20 6L9 17l-5-5"],
  checkCircle: [
    "M22 11.08V12a10 10 0 1 1-5.93-9.14",
    "M22 4L12 14.01l-3-3",
  ],
  checkDouble: ["M18 6L7 17l-5-5", "M22 10l-7.5 7.5L13 16"],
  upload: [
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M17 8l-5-5-5 5",
    "M12 3v12",
  ],
  download: [
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M7 10l5 5 5-5",
    "M12 15V3",
  ],
  fileText: [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
    "M16 13H8",
    "M16 17H8",
    "M10 9H8",
  ],
  table: ["M3 4h18v16H3z", "M3 10h18", "M10 10v10"],
  markdown: ["M2 5h20v14H2z", "M5 15V9l3 3 3-3v6", "M16.5 9v6l-2-2", "M16.5 15l2-2"],
  crosshair: [
    "M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
    "M12 2v5m0 10v5M2 12h5m10 0h5",
  ],
  trash: [
    "M3 6h18",
    "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  ],
  send: ["M22 2L11 13", "M22 2l-7 20-4-9-9-4 20-7z"],
  sparkles: [
    "M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7z",
    "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  ],
  wand: [
    "M15 4V2",
    "M15 16v-2",
    "M8 9h2",
    "M20 9h2",
    "M17.8 11.8L19 13",
    "M15 9h.01",
    "M17.8 6.2L19 5",
    "M3 21l9-9",
    "M12.2 6.2L11 5",
  ],
  logOut: [
    "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4",
    "M16 17l5-5-5-5",
    "M21 12H9",
  ],
  eye: [
    "M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z",
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  ],
  eyeOff: [
    "M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.8 21.8 0 0 1 5.06-5.94",
    "M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19",
    "M1 1l22 22",
  ],
  lock: [
    "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z",
    "M7 11V7a5 5 0 0 1 10 0v4",
  ],
  refresh: [
    "M23 4v6h-6",
    "M1 20v-6h6",
    "M3.51 9a9 9 0 0 1 14.85-3.36L23 10",
    "M1 14l4.64 4.36A9 9 0 0 0 20.49 15",
  ],
  alertCircle: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M12 8v4",
    "M12 16h.01",
  ],
  info: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M12 16v-4",
    "M12 8h.01",
  ],
  translate: [
    "M4 6h10",
    "M9 3v3",
    "M5 6c0 5 3.5 9 8 11",
    "M12 6c-1 4-4 8-8 10",
    "M14 20l4-10 4 10",
    "M15.4 16.5h5.2",
  ],
  arrowDown: ["M12 5v14", "M19 12l-7 7-7-7"],
  messageSquare: [
    "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  ],
  /* v2 Theme Icons */
  sun: [
    "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M12 2v2",
    "M12 20v2",
    "M4.93 4.93l1.41 1.41",
    "M17.66 17.66l1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "M6.34 17.66l-1.41 1.41",
    "M19.07 4.93l-1.41 1.41",
  ],
  moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"],
  monitor: [
    "M2 4a1 1 0 0 1 1-1h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z",
    "M8 21h8",
    "M12 17v4",
  ],
  /* v2 Feedback & Insights Icons */
  feedback: [
    "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z",
    "M8 12h8",
    "M12 8v8",
  ],
  shieldAlert: [
    "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
    "M12 8v4",
    "M12 16h.01",
  ],
  helpCircle: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3",
    "M12 17h.01",
  ],
  compass: [
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
    "M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z",
  ],
  bookOpen: [
    "M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z",
    "M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z",
  ],
  notebook: [
    "M4 4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z",
    "M8 7h8",
    "M8 11h8",
    "M8 15h5",
  ],
  /* v2 Zhihu-Style Memo Toolbar Icons */
  undo: ["M3 7v6h6", "M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"],
  redo: ["M21 7v6h-6", "M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13"],
  heading: ["M6 4v16", "M18 4v16", "M6 12h12"],
  bold: [
    "M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z",
    "M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z",
  ],
  italic: ["M19 4h-9", "M14 20H5", "M15 4L9 20"],
  highlighter: [
    "M9 13l8-9a2 2 0 0 1 3 3l-8 9z",
    "m9 13-2 2 3 3 2-2M7 15l-3 5 5-2",
    "M13 20h7",
  ],
  listUl: [
    "M8 6h13",
    "M8 12h13",
    "M8 18h13",
    "M3 6h.01",
    "M3 12h.01",
    "M3 18h.01",
  ],
  listOl: [
    "M10 6h11",
    "M10 12h11",
    "M10 18h11",
    "M4 6h1v4",
    "M4 10h2",
    "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1",
  ],
  quote: [
    "M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z",
    "M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z",
  ],
  minus: ["M5 12h14"],
  code: ["M16 18l6-6-6-6", "M8 6l-6 6 6 6"],
};

export function icon(name, cls = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", cls ? `yipact-icon ${cls}` : "yipact-icon");

  const list = ICON_PATHS[name] || ICON_PATHS.info;
  for (const d of list) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

/**
 * Custom Google 4-Color Minimal Geometric Mark for 「译拍即合 Yipact」
 */
export function brandMarkSvg() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const shapes = [
    {
      tag: "path",
      d: "M7 11.5C7 8.46 9.46 6 12.5 6H18.5C20.43 6 22 7.57 22 9.5",
      stroke: "#4285F4",
      "stroke-width": "3.2",
      "stroke-linecap": "round",
    },
    {
      tag: "path",
      d: "M25 20.5C25 23.54 22.54 26 19.5 26H13.5C11.57 26 10 24.43 10 22.5",
      stroke: "#34A853",
      "stroke-width": "3.2",
      "stroke-linecap": "round",
    },
    {
      tag: "path",
      d: "M11.5 16H20.5",
      stroke: "#FBBC05",
      "stroke-width": "3.2",
      "stroke-linecap": "round",
    },
    {
      tag: "circle",
      cx: "24.5",
      cy: "13.5",
      r: "2.3",
      fill: "#EA4335",
    },
    {
      tag: "circle",
      cx: "7.5",
      cy: "18.5",
      r: "2.3",
      fill: "#4285F4",
    },
  ];

  for (const spec of shapes) {
    const { tag, ...attrs } = spec;
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    svg.appendChild(node);
  }
  return svg;
}

/**
 * Concise safe DOM builder (zero innerHTML for untrusted text).
 */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.append(text instanceof Node ? text : String(text));
  return node;
}
