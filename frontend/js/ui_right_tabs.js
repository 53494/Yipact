import { createLocaleBindings } from "./i18n.js";
import { localizeError, fetchDocumentContent } from "./api.js";
import { el, icon } from "./icons.js";
import { sameMeetingRound } from "./state.js";
import { renderDocumentView } from "./ui_doc_viewer.js";

const fileIcons = { csv: "table", md: "markdown", json: "code", docx: "notebook" };

export function createRightTabs({
  pane, notesPanel, notesBadge, onOpenDocuments, onRevealWorkspace, onShowNotes, onUnavailable,
}) {
  const labels = createLocaleBindings();
  const statusLabels = createLocaleBindings();
  const bar = el("header", "right-tabs-bar");
  const tabs = el("div", "right-tabs");
  tabs.setAttribute("role", "tablist");
  labels.attrs(tabs, "chat.insightsDocs", "aria-label");
  const files = el("div", "right-file-tabs");
  const viewer = el("div", "doc-viewer");
  viewer.id = "meeting-document-panel";
  viewer.setAttribute("role", "tabpanel");
  notesPanel.id = "meeting-notes-panel";
  notesPanel.setAttribute("role", "tabpanel");
  notesPanel.setAttribute("aria-labelledby", "meeting-notes-tab");

  const notes = makeTab("meeting-notes-tab", notesPanel.id, "");
  notes.classList.add("right-notes-tab");
  labels.attrs(notes, "chat.notes", "title");
  notes.append(icon("compass"), labels.node("span", "", "chat.notes"), notesBadge);
  notes.onclick = () => showNotes();
  const manage = el("button", "right-tabs-manage");
  manage.type = "button";
  labels.attrs(manage, "chat.manageFiles", "title", "aria-label");
  manage.append(icon("plus"));
  manage.onclick = onOpenDocuments;
  tabs.append(notes, files);
  bar.append(tabs, manage);
  pane.replaceChildren(bar, notesPanel, viewer);

  let meeting = null;
  let activeId = null;
  let revision = 0;
  let releaseView;
  const fileTabs = new Map();
  // Each entry is also the in-flight request so repeated clicks share one fetch.
  const content = new Map();

  function makeTab(id, panelId, label) {
    const tab = el("button", "right-tab");
    tab.type = "button";
    tab.id = id;
    tab.title = label;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", panelId);
    return tab;
  }

  function setSelected(tab, selected) {
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }

  function activate(id) {
    statusLabels.clear();
    releaseView?.();
    releaseView = null;
    activeId = id;
    ++revision;
    notesPanel.hidden = id !== null;
    viewer.hidden = id === null;
    setSelected(notes, id === null);
    for (const [key, tab] of fileTabs) setSelected(tab, key === id);
    if (id !== null) {
      const tab = fileTabs.get(id);
      viewer.setAttribute("aria-labelledby", tab.id);
      // Scroll only the file strip. A citation must never shift the chat page.
      const rect = tab.getBoundingClientRect();
      const bounds = files.getBoundingClientRect();
      if (rect.left < bounds.left) files.scrollLeft += rect.left - bounds.left;
      else if (rect.right > bounds.right) files.scrollLeft += rect.right - bounds.right;
    }
  }

  function showNotes(restoreFocus = false) {
    activate(null);
    notes.classList.remove("has-note-hint");
    viewer.replaceChildren();
    if (restoreFocus) notes.focus({ preventScroll: true });
    onShowNotes?.();
  }

  async function openFile(id, ref = null) {
    activate(id);
    const requestRevision = revision;
    let request = content.get(id);
    if (!request) {
      request = fetchDocumentContent(meeting, id);
      content.set(id, request);
    }
    const loading = statusLabels.node("p", "doc-status", "chat.fileLoading");
    loading.setAttribute("role", "status");
    viewer.replaceChildren(loading);
    try {
      const doc = await request;
      if (requestRevision === revision) {
        statusLabels.clear();
        releaseView = renderDocumentView(viewer, doc, ref, () => showNotes(true));
      }
    } catch (error) {
      if (content.get(id) === request) content.delete(id);
      if (requestRevision !== revision) return;
      statusLabels.clear();
      const message = el("div", "doc-status");
      message.append(statusLabels.node("span", "", () => localizeError(error.detail, error.status, "chat.fileFailed")));
      message.setAttribute("role", "status");
      const retry = statusLabels.node("button", "doc-action", "chat.retry");
      retry.type = "button";
      retry.onclick = () => openFile(id, ref);
      message.append(retry);
      viewer.replaceChildren(message);
    }
  }

  function syncDocuments(snapshot, documents) {
    if (!sameMeetingRound(meeting, snapshot)) {
      reset();
      meeting = snapshot;
    }
    const live = new Set();
    for (const doc of documents) {
      const id = doc.doc_id || doc.id;
      if (!id || live.has(id)) continue;
      const position = live.size;
      live.add(id);
      let tab = fileTabs.get(id);
      if (!tab) {
        const type = doc.filename.split(".").pop().toLowerCase();
        tab = makeTab(`meeting-file-${id}`, viewer.id, doc.filename);
        tab.dataset.docId = id;
        tab.dataset.type = type;
        tab.append(icon(fileIcons[type] || "fileText"), el("span", "right-tab-name", doc.filename));
        tab.onclick = () => { if (activeId !== id) openFile(id); };
        setSelected(tab, false);
        fileTabs.set(id, tab);
      }
      if (files.children[position] !== tab) files.insertBefore(tab, files.children[position] || null);
    }
    for (const [id, tab] of fileTabs) {
      if (live.has(id)) continue;
      if (activeId === id) showNotes(tab === document.activeElement || viewer.contains(document.activeElement));
      tab.remove();
      content.delete(id);
      fileTabs.delete(id);
    }
  }

  function openDocumentRef(ref) {
    let id = ref?.doc_id;
    if (!id && ref?.filename) {
      const matches = [...fileTabs].filter(([, tab]) => tab.title === ref.filename);
      if (matches.length === 1) id = matches[0][0];
    }
    openDocument(id, ref);
  }

  function openDocument(id, ref = null) {
    if (!fileTabs.has(id)) {
      onUnavailable?.();
      return;
    }
    onRevealWorkspace?.();
    openFile(id, ref);
    fileTabs.get(id).focus({ preventScroll: true });
  }

  function reset() {
    meeting = null;
    content.clear();
    fileTabs.clear();
    files.replaceChildren();
    viewer.replaceChildren();
    notes.classList.remove("has-note-hint");
    activate(null);
  }

  files.addEventListener("wheel", (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const previous = files.scrollLeft;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? files.clientWidth : 1;
    files.scrollLeft += event.deltaY * unit;
    if (files.scrollLeft !== previous) event.preventDefault();
  }, { passive: false });

  tabs.addEventListener("keydown", (event) => {
    const buttons = [notes, ...files.children];
    const current = buttons.indexOf(event.target);
    if (current < 0) return;
    const step = getComputedStyle(tabs).direction === "rtl" ? -1 : 1;
    const destinations = {
      Home: 0, End: buttons.length - 1,
      ArrowRight: (current + buttons.length + step) % buttons.length,
      ArrowLeft: (current + buttons.length - step) % buttons.length,
    };
    if (!Object.hasOwn(destinations, event.key)) return;
    event.preventDefault();
    const dest = buttons[destinations[event.key]];
    dest.focus({ preventScroll: true });
    dest.click();
  });

  activate(null);
  return {
    syncDocuments, openDocument, openDocumentRef, showNotes, reset,
    refreshLocale() { labels.refresh(); statusLabels.refresh(); releaseView?.refreshLocale?.(); },
    isReadingDocument: () => activeId !== null,
    hintNotes() {
      notes.classList.remove("has-note-hint");
      void notes.offsetWidth;
      notes.classList.add("has-note-hint");
    },
  };
}
