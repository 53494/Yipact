import { el } from "./icons.js";
import defaultMessages from "./locales/zh.js";

export const languageNames = {
  zh: "简体中文", "zh-Hant": "繁體中文", yue: "粤语", en: "English", ja: "日本語",
  ko: "한국어", ar: "العربية", fr: "Français", de: "Deutsch", es: "Español",
};
export const languageTag = code => ({ zh: "zh-Hans", yue: "yue-Hant" }[code] || code);
const catalogs = new Map([["zh", defaultMessages]]);
let locale = "zh";
export const currentLocale = () => locale;

export async function loadLocale(language) {
  if (!Object.hasOwn(languageNames, language) || catalogs.has(language)) return;
  const { default: messages } = await import(`./locales/${language}.js`);
  catalogs.set(language, messages);
}

export function setLocale(language) {
  const next = catalogs.has(language) ? language : "zh";
  const changed = next !== locale;
  locale = next;
  document.documentElement.lang = languageTag(locale);
  document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  return changed;
}

export function t(key, values = {}) {
  const template = catalogs.get(locale)[key] ?? defaultMessages[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : token);
}

// Each view owns its bindings. Updating labels preserves user content, focus,
// pending uploads and undo history. Dynamic lists release bindings when rebuilt.
export function createLocaleBindings() {
  const updates = [];
  const read = key => typeof key === "function" ? key() : t(key);
  function register(update) {
    update();
    updates.push(update);
  }
  function bind(node, property, key) {
    register(() => { node[property] = read(key); });
  }
  return {
    bind,
    text(key) {
      const text = document.createTextNode("");
      bind(text, "data", key);
      return text;
    },
    node(tag, className, key) {
      const node = el(tag, className);
      bind(node, "textContent", key);
      return node;
    },
    attrs(node, key, ...names) {
      register(() => {
        const value = read(key);
        for (const name of names) node.setAttribute(name, value);
      });
    },
    refresh() { updates.forEach(update => update()); },
    clear() { updates.length = 0; },
  };
}
