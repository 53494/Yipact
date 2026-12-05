import { submitAccount } from "./api.js";
import { t } from "./i18n.js";
import { el, icon } from "./icons.js";
import { store } from "./state.js";

function button(key, className, action) {
  const node = el("button", className, t(key));
  node.type = "button";
  node.onclick = action;
  return node;
}

export function createAccountMenu({ openSettings, onIdentityChange, showToast }) {
  const root = el("div", "account-control");
  const trigger = el("button", "workspace-user-chip");
  trigger.type = "button";
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "workspace-account-menu");
  const menu = el("div", "account-menu");
  menu.id = "workspace-account-menu";
  menu.hidden = true;
  root.append(trigger, menu);
  let dialog = null;

  function closeMenu() {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  trigger.onclick = () => {
    if (!menu.hidden) return closeMenu();
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    menu.querySelector("button")?.focus();
  };
  document.addEventListener("pointerdown", event => {
    if (!root.contains(event.target)) closeMenu();
  });
  root.addEventListener("focusout", event => {
    if (event.relatedTarget && !root.contains(event.relatedTarget)) closeMenu();
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !menu.hidden) {
      closeMenu();
      trigger.focus();
    }
  });

  function open(initial = "login") {
    closeMenu();
    dialog?.close();
    const sheet = el("dialog", "modal-sheet is-narrow account-dialog");
    dialog = sheet;
    const title = el("h2", "modal-title");
    title.id = "account-dialog-title";
    sheet.setAttribute("aria-labelledby", title.id);
    const header = el("div", "modal-header");
    const dismiss = el("button", "btn-icon");
    dismiss.type = "button";
    dismiss.ariaLabel = t("ui.close");
    dismiss.append(icon("x"));
    dismiss.onclick = () => sheet.close();
    header.append(title, dismiss);
    const form = el("form", "meeting-form");
    const body = el("div", "modal-body");
    const footer = el("div", "modal-footer account-actions");
    form.append(body, footer);
    sheet.append(header, form);
    sheet.addEventListener("close", () => {
      sheet.remove();
      if (dialog === sheet) dialog = null;
    });
    let mode = initial;
    let email = store.user?.email || "";
    let username = "";
    let busy = false;
    sheet.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
    function page(nextMode, notice = "") {
      mode = nextMode;
      title.textContent = t("auth." + mode);
      body.replaceChildren();
      footer.replaceChildren();
      const fields = {};
      function field(name, type, key, autocomplete, value = "") {
        const label = el("label", "field-group");
        const input = el("input", "input");
        input.name = name;
        input.type = type;
        input.autocomplete = autocomplete;
        input.required = true;
        input.value = value;
        input.dir = "auto";
        label.append(el("span", "field-label", t(key)), input);
        body.append(label);
        fields[name] = input;
        return input;
      }
      const message = el("p", "field-hint account-notice", notice);
      message.setAttribute("role", "status");
      if (mode === "verify" || mode === "reset") message.textContent = t("auth.sent", { email });
      message.hidden = !message.textContent;
      body.append(message);
      if (mode === "login" || mode === "register") {
        const input = field("username", "text", "auth.username", "username", username);
        input.maxLength = 32;
        if (mode === "register") input.minLength = 2;
      }
      if (mode === "register" || mode === "forgot") {
        field("email", "email", "auth.email", "email", email).maxLength = 254;
      }
      if (mode === "verify" || mode === "reset") {
        const code = field("code", "text", "auth.code", "one-time-code");
        code.inputMode = "numeric";
        code.pattern = "[0-9]{6}";
        code.maxLength = 6;
      }
      if (["login", "register", "reset"].includes(mode)) {
        const password = field("password", "password", mode === "reset" ? "auth.newPassword" : "auth.password",
          mode === "login" ? "current-password" : "new-password");
        password.maxLength = 128;
        if (mode !== "login") {
          password.minLength = 8;
          password.placeholder = t("auth.passwordHint");
        }
      }
      if (mode === "login") {
        const remember = el("label", "account-remember");
        fields.remember = el("input");
        fields.remember.type = "checkbox";
        remember.append(fields.remember, el("span", "", t("auth.remember")));
        body.append(remember);
      }
      if (mode === "account") {
        const info = el("dl", "account-details");
        for (const key of ["username", "email"]) {
          info.append(el("dt", "field-hint", t("auth." + key)), el("dd", "", store.user?.[key]));
        }
        body.append(info);
      }
      const error = el("p", "modal-error");
      error.setAttribute("role", "alert");
      error.hidden = true;
      body.append(error);
      function link(label, go) {
        footer.append(button("auth." + label, "workspace-text-button", () => page(go)));
      }
      if (mode === "login") {
        link("register", "register");
        link("forgot", "forgot");
      } else if (mode === "account") {
        link("reset", "forgot");
      } else {
        link(store.user ? "account" : "login", store.user ? "account" : "login");
      }
      async function run(action) {
        if (busy) return;
        busy = true;
        form.inert = true;
        dismiss.disabled = true;
        error.hidden = true;
        try {
          await action();
        } catch (err) {
          if (err.detail === "email_unverified" && err.email) {
            email = err.email;
            page("verify");
          } else {
            error.textContent = err.message || t("error.request");
            error.hidden = false;
          }
        } finally {
          busy = false;
          form.inert = false;
          dismiss.disabled = false;
        }
      }
      if (mode === "verify" || mode === "reset") {
        footer.append(button("auth.resend", "workspace-text-button", () => run(async () => {
          await submitAccount(mode === "verify" ? "resend-verification" : "forgot-password", { email });
          showToast(t("auth.sent", { email }), "success");
        })));
      }
      if (mode !== "account") {
        const key = mode === "forgot" ? "sendCode" : mode;
        const primary = el("button", "btn btn-primary btn-sm", t("auth." + key));
        primary.type = "submit";
        footer.append(primary);
      }
      form.onsubmit = event => {
        event.preventDefault();
        run(async () => {
          const password = fields.password?.value;
          const code = fields.code?.value;
          if (fields.email) email = fields.email.value.trim();
          if (fields.username) username = fields.username.value.trim();
          if (mode === "register") {
            await submitAccount("register", { username, email, password });
            page("verify");
          } else if (mode === "forgot") {
            await submitAccount("forgot-password", { email });
            page("reset");
          } else if (mode === "reset") {
            await submitAccount("reset-password", { email, code, password });
            if (store.user) onIdentityChange();
            else page("login", t("auth.resetDone"));
          } else if (mode === "login" || mode === "verify") {
            if (mode === "login") await submitAccount("login", { username, password, remember: fields.remember.checked });
            else await submitAccount("verify-email", { email, code });
            onIdentityChange();
          }
        });
      };
      requestAnimationFrame(() => { if (sheet.open) (body.querySelector("input") || dismiss).focus(); });
    }
    document.body.append(sheet);
    page(initial);
    sheet.showModal();
  }
  function sync() {
    const user = store.user;
    const label = user?.username || t("auth.guest");
    trigger.ariaLabel = t("auth.account") + " · " + label;
    trigger.title = trigger.ariaLabel;
    trigger.replaceChildren(el("span", "workspace-user-avatar", user ? Array.from(label)[0].toUpperCase() : "Y"),
      el("span", "workspace-user-label", label), icon("chevronDown"));
    function item(key, symbol, action) {
      const node = button(key, "account-menu-item", () => { closeMenu(); action(); });
      node.prepend(icon(symbol));
      menu.append(node);
    }
    menu.replaceChildren();
    if (user) item("auth.account", "lock", () => open("account"));
    else {
      item("auth.login", "lock", () => open("login"));
      item("auth.register", "plus", () => open("register"));
    }
    item("ui.settings", "settings", () => openSettings({ level: 1 }));
    if (user) item("auth.logout", "logOut", async () => {
      trigger.disabled = true;
      try {
        await submitAccount("logout", {});
        onIdentityChange();
      } catch (err) {
        showToast(err.message, "error");
        trigger.disabled = false;
      }
    });
  }
  sync();
  return { root, sync, open };
}
