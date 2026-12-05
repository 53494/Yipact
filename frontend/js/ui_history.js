import { continueMeeting, fetchMeetingHistory, getReplay } from "./api.js";
import { currentLocale, languageTag, t } from "./i18n.js";
import { el, icon } from "./icons.js";
import { copyToClipboard, formatMeetingCode, langLabel, store } from "./state.js";

export function createHistory({ openLogin, enterMeeting, showToast }) {
  const preview = el("div", "history-list");
  const full = el("div", "history-list");
  let records = [];
  let generation = 0;
  let loading = false;
  let failure = "";
  let opening = false;
  let pollTimer;

  function card(record) {
    const node = el("article", "history-card");
    const header = el("div", "history-card-header");
    const code = record.formatted_code || formatMeetingCode(record.code);
    const heading = el("h3", "history-card-title");
    const review = el("button", "history-review", record.title || t("history.review"));
    review.type = "button";
    review.dir = "auto";
    heading.append(review);
    const resume = el("button", "btn btn-secondary btn-sm", t("history.continue"));
    resume.type = "button";
    resume.append(icon("arrowRight"));
    header.append(heading, resume);
    const meta = el("div", "history-meta");
    const copy = el("button", "history-code");
    copy.type = "button";
    copy.title = t("home.copy");
    copy.ariaLabel = t("home.copy") + " " + code;
    copy.append(el("bdi", "", code), icon("copy"));
    copy.onclick = async () => {
      const success = await copyToClipboard(record.code);
      showToast(t(success ? "home.copied" : "home.copyFail"), success ? "success" : "warning");
    };
    meta.append(copy);
    const timestamp = record.ended_at || record.started_at;
    if (timestamp && !Number.isNaN(Date.parse(timestamp))) {
      const time = el("time", "", new Intl.DateTimeFormat(languageTag(currentLocale()), {
        dateStyle: "medium", timeStyle: "short",
      }).format(new Date(timestamp)));
      time.dateTime = timestamp;
      meta.append(time);
    }
    node.append(header, meta);
    const parties = (record.participants || []).map(person => {
      const name = person.display_name || t(person.role === "host" ? "history.host" : "history.guest");
      return person.language ? name + " · " + langLabel(person.language) : name;
    });
    if (parties.length) node.append(el("p", "history-parties", parties.join("  /  ")));
    if (record.summary) {
      const summary = el("p", "history-summary");
      summary.append(el("strong", "", t(record.summary_source === "ai" ? "history.aiSummary" : "history.summary")),
        document.createTextNode(" " + record.summary));
      node.append(summary);
    } else if (record.summary_source === "pending" || record.summary_source === "empty") {
      node.append(el("p", "history-summary", t(record.summary_source === "empty" ? "history.noMessages" : "history.pending")));
    }
    async function open(replay) {
      if (opening) return;
      opening = true;
      review.disabled = resume.disabled = true;
      const userId = store.user?.id;
      try {
        const snapshot = await (replay ? getReplay(record) : continueMeeting(record.code));
        if (userId && store.user?.id === userId && store.view === "home") enterMeeting(snapshot, { replay });
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        opening = false;
        review.disabled = resume.disabled = false;
      }
    }
    review.onclick = () => open(true);
    resume.onclick = () => open(false);
    return node;
  }
  function render() {
    for (const [list, visible] of [[preview, records.slice(0, 3)], [full, records]]) {
      list.replaceChildren();
      if (visible.length) {
        list.append(...visible.map(card));
        continue;
      }
      const empty = el("div", "workspace-empty-state");
      const mark = el("div", "workspace-empty-icon");
      mark.append(icon("messageSquare"));
      empty.append(mark);
      if (failure) {
        empty.append(el("p", "workspace-empty-body", failure));
        const retry = el("button", "workspace-text-button", t("viewer.retry"));
        retry.onclick = refresh;
        empty.append(retry);
      } else if (!store.accountReady || loading) {
        empty.append(el("span", "spinner"));
        empty.setAttribute("aria-busy", "true");
      } else if (!store.user) {
        empty.append(el("p", "workspace-empty-body", t("history.signIn")));
        const login = el("button", "workspace-text-button", t("auth.login"));
        login.type = "button";
        login.onclick = openLogin;
        empty.append(login);
      } else {
        empty.append(el("h3", "workspace-empty-title", t("workspace.recent.emptyTitle")),
          el("p", "workspace-empty-body", t("history.empty")));
      }
      list.append(empty);
    }
  }
  function suspend() {
    clearTimeout(pollTimer);
    generation++;
  }
  async function refresh({ background = false } = {}) {
    suspend();
    const request = generation;
    const id = store.user?.id;
    if (!background) {
      records = [];
      loading = Boolean(id);
      failure = "";
      render();
    }
    if (!id) return;
    try {
      const result = await fetchMeetingHistory();
      if (request === generation && store.user?.id === id) {
        const next = result.meetings || [];
        if (!background || JSON.stringify(next) !== JSON.stringify(records)) {
          records = next;
          loading = false;
          render();
        }
      }
    } catch (err) {
      if (request === generation && !background) {
        failure = err.message;
        loading = false;
        render();
      }
    } finally {
      if (request === generation && store.view === "home" && records.some(record => record.summary_source === "pending")) {
        pollTimer = setTimeout(() => refresh({ background: true }), 4000);
      }
    }
  }
  render();
  return { preview, full, refresh, render, suspend };
}
