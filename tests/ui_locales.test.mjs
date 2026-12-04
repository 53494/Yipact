import assert from "node:assert/strict";
import test from "node:test";
import { languageNames, loadLocale, setLocale, t } from "../frontend/js/i18n.js";
import defaults from "../frontend/js/locales/zh.js";

test("each selectable language supplies the same messages and interpolation fields", async () => {
  const fields = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const language of Object.keys(languageNames)) {
    const { default: messages } = await import(`../frontend/js/locales/${language}.js`);
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(defaults).sort(), language);
    for (const [key, value] of Object.entries(messages)) {
      assert.ok(value.trim(), language + " " + key);
      assert.deepEqual(fields(value), fields(defaults[key]), language + " " + key);
    }
  }
});

test("selecting a loaded pack updates the shell language, direction and named arguments", async () => {
  globalThis.document = { documentElement: {} };
  try {
    await loadLocale("ar");
    setLocale("ar");
    assert.equal(document.documentElement.dir, "rtl");
    assert.equal(document.documentElement.lang, "ar");
    assert.match(t("file.remove", { name: "报价.pdf" }), /报价\.pdf/);
    await loadLocale("en");
    setLocale("en");
    assert.equal(t("file.remove", { name: "draft.csv" }), "Remove draft.csv");
    assert.equal(document.documentElement.dir, "ltr");
  } finally {
    setLocale("zh");
    delete globalThis.document;
  }
});
