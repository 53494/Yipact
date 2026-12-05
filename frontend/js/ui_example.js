const DEMO_CODE = "482 · 910 · 374";

export function createUsageExample({ el, icon, t, onClose }) {
  const backdrop = el("div", "usage-demo-backdrop");
  backdrop.setAttribute("role", "presentation");
  const dialog = el("section", "usage-demo-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.tabIndex = -1;

  const header = el("header", "usage-demo-header");
  const headerCopy = el("div", "usage-demo-header-copy");
  const headerEyebrow = el("div", "usage-demo-kicker");
  const headerTitle = el("h2", "usage-demo-title");
  const headerDescription = el("p", "usage-demo-description");
  headerCopy.append(headerEyebrow, headerTitle, headerDescription);
  const closeButton = el("button", "usage-demo-close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", t("workspace.example.close"));
  closeButton.append(icon("x"));
  header.append(headerCopy, closeButton);

  const progress = el("div", "usage-demo-progress");
  const progressTrack = el("div", "usage-demo-progress-track");
  const progressFill = el("span", "usage-demo-progress-fill");
  progressTrack.append(progressFill);
  const progressLabel = el("span", "usage-demo-progress-label");
  progress.append(progressTrack, progressLabel);

  const content = el("div", "usage-demo-content");
  const stepNav = el("nav", "usage-demo-step-nav");
  stepNav.setAttribute("aria-label", "演示步骤导航");
  const previousButton = el("button", "usage-demo-secondary usage-demo-step-previous");
  previousButton.type = "button";
  const nextButton = el("button", "usage-demo-primary usage-demo-step-next");
  nextButton.type = "button";
  stepNav.append(previousButton, nextButton);
  const footer = el("footer", "usage-demo-footer");
  const replayButton = el("button", "usage-demo-secondary");
  replayButton.type = "button";
  footer.append(replayButton);
  dialog.append(header, progress, content, stepNav, footer);
  backdrop.append(dialog);

  let stepIndex = 0;
  let memoOrganized = false;
  const manualMemoItems = [];
  const galleryKeyHandlers = [];
  let closed = false;

  const stepTitles = [
    ["建立会谈 · Create or join", "创建并加入示例会谈", "Create and join a sample meeting"],
    ["双语消息 · Bilingual messages", "双方各自使用熟悉的语言", "Both participants use their own language"],
    ["识别重点 · Spot the annotations", "标记显示在收到的译文上", "Annotations appear on received translations"],
    ["查看解释 · Review the notes", "从标记查看依据与待确认项", "Explore evidence and open questions"],
    ["整理纪要 · Organize the memo", "整理、补充并导出会谈纪要", "Organize, edit and export the memo"],
  ];
  const stepDescriptions = [
    "中文用户创建示例会谈，英文用户用演示会议码加入。 / A Chinese-speaking host starts a sample room; an English-speaking client joins with a demo code.",
    "双方各自用熟悉的语言发言，收到对方消息时查看译文。 / Each person writes in their own language and reads the incoming translation.",
    "标记只出现在对方消息的译文中，原文和自己发出的消息保持原样。 / Annotations appear on received translations, not on originals or your own messages.",
    "点开标记查看术语、资料依据、可能含义、风险与澄清问题。 / Open an annotation to review terms, source evidence, possible meaning, risks and follow-up questions.",
    "AI 整理预设纪要，也可手动补充并导出；本演示不会保存到真实会谈。 / Review a sample AI memo, add a note and export it. Nothing is saved to a real meeting.",
  ];

  function demoPanel({ language, title: panelTitle, description: panelDescription, body }) {
    const panel = el("section", `usage-demo-panel ${language === "en" ? "is-english" : "is-chinese"}`);
    const heading = el("div", "usage-demo-panel-heading");
    heading.append(
      el("span", "usage-demo-language-pill", language === "zh" ? "中文用户视角" : "English user view"),
      el("h3", "usage-demo-panel-title", panelTitle),
      el("p", "usage-demo-panel-description", panelDescription),
    );
    panel.append(heading, body);
    return panel;
  }

  function imageGallery(items, altPrefix) {
    const body = el("div", "usage-demo-panel-body usage-demo-media-body");
    const stage = el("div", "usage-demo-media-stage");
    stage.tabIndex = -1;
    const imageButton = el("button", "usage-demo-image-open");
    imageButton.type = "button";
    const image = el("img", "usage-demo-image");
    image.loading = "lazy";
    image.alt = "";
    const caption = el("div", "usage-demo-media-caption");
    const english = altPrefix.toLowerCase().includes("english");
    const enlargeHint = english ? "Click image to enlarge" : "点击图片放大";
    const galleryNav = el("div", "usage-demo-gallery-nav");
    const previousImage = el("button", "usage-demo-gallery-arrow", "‹");
    previousImage.type = "button";
    previousImage.setAttribute("aria-label", english ? "Previous image" : "上一张图片");
    const nextImage = el("button", "usage-demo-gallery-arrow", "›");
    nextImage.type = "button";
    nextImage.setAttribute("aria-label", english ? "Next image" : "下一张图片");
    if (items.length > 1) galleryNav.append(previousImage, nextImage);

    const lightbox = el("div", "usage-demo-lightbox");
    lightbox.setAttribute("role", "dialog");
    lightbox.setAttribute("aria-modal", "true");
    lightbox.setAttribute("aria-label", english ? `${altPrefix} image preview` : `${altPrefix}图片预览`);
    lightbox.setAttribute("aria-hidden", "true");
    const previewImage = el("img", "usage-demo-lightbox-image");
    const previewCaption = el("div", "usage-demo-lightbox-caption");
    const closePreview = el("button", "usage-demo-lightbox-close", "×");
    closePreview.type = "button";
    closePreview.setAttribute("aria-label", english ? "Close image preview" : "关闭图片预览");
    lightbox.append(previewImage, previewCaption, closePreview);
    backdrop.append(lightbox);
    let current = 0;
    function closeLightbox() {
      lightbox.classList.remove("is-open");
      lightbox.setAttribute("aria-hidden", "true");
      imageButton.focus();
    }
    function openLightbox() {
      previewImage.src = items[current].src;
      previewImage.alt = `${altPrefix}: ${items[current].label}`;
      previewCaption.textContent = `${current + 1} / ${items.length} · ${items[current].label}`;
      lightbox.classList.add("is-open");
      lightbox.setAttribute("aria-hidden", "false");
      closePreview.focus();
    }
    function show(index) {
      current = (index + items.length) % items.length;
      const item = items[current];
      image.src = item.src;
      image.alt = `${altPrefix}: ${item.label}`;
      caption.textContent = `${current + 1} / ${items.length} · ${item.label} · ${enlargeHint}`;
      if (lightbox.classList.contains("is-open")) {
        previewImage.src = item.src;
        previewImage.alt = image.alt;
        previewCaption.textContent = `${current + 1} / ${items.length} · ${item.label}`;
      }
    }
    imageButton.setAttribute("aria-label", `${altPrefix}，点击放大预览`);
    imageButton.append(image);
    imageButton.onclick = openLightbox;
    previousImage.onclick = () => show(current - 1);
    nextImage.onclick = () => show(current + 1);
    closePreview.onclick = closeLightbox;
    lightbox.addEventListener("click", event => { if (event.target === lightbox) closeLightbox(); });
    const removeLightboxKey = event => {
      if (!lightbox.classList.contains("is-open")) return;
      if (event.key === "Escape") { event.stopImmediatePropagation(); closeLightbox(); }
      if (event.key === "ArrowRight") { event.stopImmediatePropagation(); show(current + 1); }
      if (event.key === "ArrowLeft") { event.stopImmediatePropagation(); show(current - 1); }
    };
    document.addEventListener("keydown", removeLightboxKey, true);
    galleryKeyHandlers.push(removeLightboxKey);
    imageButton.setAttribute("aria-label", `${altPrefix}: ${enlargeHint}`);
    stage.append(imageButton, galleryNav);
    body.append(stage, caption);
    show(0);
    return body;
  }

  function silentVideo(src, label, language) {
    const english = language === "en";
    const body = el("div", "usage-demo-panel-body usage-demo-media-body");
    const video = el("video", "usage-demo-video");
    video.src = src;
    video.preload = "metadata";
    video.playsInline = true;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.controls = false;
    video.setAttribute("aria-label", label);
    video.setAttribute("disablePictureInPicture", "");
    video.setAttribute("controlsList", "nodownload noremoteplayback");
    const controls = el("div", "usage-demo-video-controls");
    const play = el("button", "usage-demo-secondary", english ? "▶ Play" : "▶ 播放");
    play.type = "button";
    const seek = el("input", "usage-demo-video-seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = "1000";
    seek.value = "0";
    seek.setAttribute("aria-label", english ? "Video progress" : "视频进度");
    const clock = el("span", "usage-demo-video-time", "0:00");
    const formatTime = value => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
    play.onclick = async () => {
      if (video.paused) {
        video.muted = true;
        video.volume = 0;
        try { await video.play(); } catch { /* Browser may require another user gesture. */ }
      } else video.pause();
    };
    video.onplay = () => { video.muted = true; video.volume = 0; play.textContent = english ? "Ⅱ Pause" : "Ⅱ 暂停"; };
    video.onpause = () => { play.textContent = english ? "▶ Resume" : "▶ 继续播放"; };
    video.onloadedmetadata = () => {
      video.playbackRate = Math.max(1, video.duration / 5.8);
      clock.textContent = `0:00 / ${formatTime(video.duration / video.playbackRate)}`;
    };
    video.ontimeupdate = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) seek.value = String(Math.round(video.currentTime / video.duration * 1000));
      clock.textContent = `${formatTime(video.currentTime / video.playbackRate)} / ${formatTime((video.duration || 0) / video.playbackRate)}`;
    };
    seek.oninput = () => { if (Number.isFinite(video.duration)) video.currentTime = Number(seek.value) / 1000 * video.duration; };
    controls.append(play, seek, clock);
    body.append(el("div", "usage-demo-video-stage", ""));
    body.lastChild.append(video);
    body.append(controls);
    return body;
  }

  function card(label, text, className = "") {
    const node = el("div", `usage-demo-sample-card ${className}`.trim());
    node.append(el("div", "usage-demo-sample-label", label), el("div", "usage-demo-sample-text", text));
    return node;
  }

  function message({ author, original, translation, outgoing = false }) {
    const node = el("article", `usage-demo-chat-message ${outgoing ? "is-outgoing" : "is-incoming"}`);
    node.append(el("div", "usage-demo-chat-author", author), el("p", "usage-demo-chat-original", original));
    if (translation) node.append(el("p", "usage-demo-chat-translation", translation));
    return node;
  }

  function markedLine(parts) {
    const line = el("p", "usage-demo-marked-line");
    for (const [text, className = ""] of parts) line.append(el("span", className, text));
    return line;
  }

  function legend() {
    const node = el("div", "usage-demo-legend");
    node.append(
      el("span", "usage-demo-mark-term", "PO / FOB Shenzhen"),
      el("span", "usage-demo-mark-source", "会前资料提及 / In brief"),
      el("span", "usage-demo-mark-phrase", "待确认语段 / Review"),
    );
    return node;
  }

  function stepOne() {
    return [
      demoPanel({ language: "zh", title: "中文用户：创建会谈", description: "从真实页面了解如何创建并等待对方加入。", body: imageGallery([
        { src: "/js/assets/demo/step1/zh-create.png", label: "创建会谈" },
        { src: "/js/assets/demo/step1/zh-waiting.png", label: "等待对方加入" },
      ], "中文用户") }),
      demoPanel({ language: "en", title: "English user: join", description: "查看英文用户加入已有会谈的实际页面。", body: imageGallery([
        { src: "/js/assets/demo/step1/en-join.png", label: "Join a meeting" },
      ], "English user") }),
    ];
  }

  function stepTwo() {
    return [
      demoPanel({ language: "zh", title: "中文用户：查看双语消息", description: "静音录屏展示中文侧的会话消息与译文。", body: silentVideo("/js/assets/demo/step2/zh-messages.mp4", "中文用户双语消息演示", "zh") }),
      demoPanel({ language: "en", title: "English user: read the conversation", description: "英文侧录屏展示另一端收到的翻译。", body: silentVideo("/js/assets/demo/step2/en-messages.mp4", "English user bilingual messages demo", "en") }),
    ];
  }

  function stepThree() {
    return [
      demoPanel({ language: "zh", title: "中文视角：收到的标记", description: "标记出现在收到的译文中；点击缩略图查看大图。", body: imageGallery([
        { src: "/js/assets/demo/step3/zh-annotations.png", label: "中文译文标记" },
      ], "中文视角") }),
      demoPanel({ language: "en", title: "English view: received annotations", description: "See the English-side annotations on its incoming translation.", body: imageGallery([
        { src: "/js/assets/demo/step3/en-annotations.png", label: "English translation annotations" },
      ], "English user view") }),
    ];
  }

  function noteCard(label, titleText, bodyText, variant) {
    const node = el("article", `usage-demo-note-card ${variant}`);
    node.append(el("span", "usage-demo-note-label", label), el("strong", "usage-demo-note-title", titleText), el("p", "usage-demo-note-body", bodyText));
    return node;
  }

  function stepFour() {
    return [
      demoPanel({ language: "zh", title: "中文视角：查看标记详情", description: "三张真实截图分别展示术语、资料回溯与重点语段。", body: imageGallery([
        { src: "/js/assets/demo/step4/zh-term.png", label: "专业术语解释" },
        { src: "/js/assets/demo/step4/zh-source.png", label: "会前资料原文回溯" },
        { src: "/js/assets/demo/step4/zh-phrase.png", label: "潜在含义与待确认项" },
      ], "中文备注") }),
      demoPanel({ language: "en", title: "English view: open annotation details", description: "Switch among the actual term, source and phrase explanations.", body: imageGallery([
        { src: "/js/assets/demo/step4/en-term.png", label: "Trade term explanation" },
        { src: "/js/assets/demo/step4/en-source.png", label: "Meeting document reference" },
        { src: "/js/assets/demo/step4/en-phrase.png", label: "Possible meaning and questions" },
      ], "English notes") }),
    ];
  }

  function memoPane(language) {
    const english = language === "en";
    const pane = el("div", `usage-demo-memo-pane ${english ? "is-english" : "is-chinese"}`);
    const summary = el("div", "usage-demo-memo-summary");
    if (!memoOrganized) {
      summary.append(el("p", "usage-demo-memo-placeholder", english ? "Select AI organize to view the sample meeting summary." : "点击“AI 整理”查看示例会谈纪要。"));
    } else {
      const confirmed = el("section", "usage-demo-memo-group");
      confirmed.append(el("h4", "", english ? "Confirmed follow-ups" : "已安排跟进"));
      const confirmedList = el("ul", "");
      for (const item of (english
        ? ["Supplier: send report list and FOB/CIF quotation assumptions by Dec 5.", "Buyer: provide packaging artwork and warehouse address by Dec 8."]
        : ["供应商：12月5日前发送报告清单及FOB/CIF报价假设。", "客户：计划于12月8日前确认包装稿和仓库地址。"])) confirmedList.append(el("li", "", item));
      confirmed.append(confirmedList);
      const pending = el("section", "usage-demo-memo-group");
      pending.append(el("h4", "", english ? "Still to confirm" : "仍待确认"));
      const pendingList = el("ul", "");
      for (const item of (english
        ? ["PO approval and payment terms; OA 60 days is not accepted.", "Capacity reservation terms and Feb 5 delivery feasibility."]
        : ["PO审批结果与付款条件（OA 60天尚未接受）。", "预留产能条件，以及2月5日前送达是否可行。" ])) pendingList.append(el("li", "", item));
      pending.append(pendingList);
      summary.append(confirmed, pending);
    }
    const manualList = el("ul", "usage-demo-manual-list");
    for (const item of manualMemoItems) manualList.append(el("li", "", item));
    const composer = el("form", "usage-demo-memo-composer");
    const input = el("input", "usage-demo-memo-input");
    input.type = "text";
    input.maxLength = 180;
    input.placeholder = english ? "Add a private note to this demo…" : "手动添加一条示例事项…";
    input.setAttribute("aria-label", english ? "Add a demo memo item" : "添加演示备忘录事项");
    const addButton = el("button", "usage-demo-secondary", english ? "+ Add" : "+ 添加事项");
    addButton.type = "submit";
    composer.append(input, addButton);
    composer.onsubmit = (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) { input.focus(); return; }
      manualMemoItems.push(value);
      renderStep();
    };
    const actions = el("div", "usage-demo-memo-actions");
    const organizeButton = el("button", "usage-demo-primary", english ? "AI organize · sample" : "AI 整理 · 示例");
    organizeButton.type = "button";
    organizeButton.onclick = () => { memoOrganized = true; renderStep(); };
    const exportButton = el("button", "usage-demo-secondary", english ? "Export .txt" : "导出 .txt");
    exportButton.type = "button";
    exportButton.onclick = () => {
      const lines = english
        ? ["Yipact demo memo", "", "Confirmed follow-ups", "- Supplier: send report list and FOB/CIF quotation assumptions by Dec 5.", "- Buyer: provide packaging artwork and warehouse address by Dec 8.", "", "Still to confirm", "- PO approval and payment terms; OA 60 days is not accepted.", "- Capacity reservation terms and Feb 5 delivery feasibility.", ...manualMemoItems.map(item => `- ${item}`)]
        : ["译拍即合 · 示例会谈纪要", "", "已安排跟进", "- 供应商：12月5日前发送报告清单及FOB/CIF报价假设。", "- 客户：计划于12月8日前确认包装稿和仓库地址。", "", "仍待确认", "- PO审批结果与付款条件（OA 60天尚未接受）。", "- 预留产能条件，以及2月5日前送达是否可行。", ...manualMemoItems.map(item => `- ${item}`)];
      const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
      const anchor = el("a");
      anchor.href = url;
      anchor.download = english ? "yipact-demo-memo-en.txt" : "yipact-demo-memo-zh.txt";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    actions.append(organizeButton, exportButton);
    pane.append(summary, manualList, composer, actions, el("small", "usage-demo-footnote", english ? "Sample only. Not saved to a real meeting or profile." : "仅供演示，不会保存到真实会谈或个人记录。"));
    return pane;
  }

  function stepFive() {
    return [
      demoPanel({ language: "zh", title: "中文用户：整理会谈备忘录", description: "静音录屏展示 AI 整理、手动补充和导出。", body: silentVideo("/js/assets/demo/step5/zh-memo.mp4", "中文用户备忘录演示", "zh") }),
      demoPanel({ language: "en", title: "English user: review the memo", description: "The English-side recording shows its memo workflow.", body: silentVideo("/js/assets/demo/step5/en-memo.mp4", "English user memo demo", "en") }),
    ];
  }

  const steps = [stepOne, stepTwo, stepThree, stepFour, stepFive];

  function renderStep() {
    const [combinedTitle, zhTitle, enTitle] = stepTitles[stepIndex];
    headerTitle.textContent = combinedTitle;
    headerDescription.textContent = stepDescriptions[stepIndex];
    headerEyebrow.textContent = `${stepIndex + 1} / ${steps.length} · ${t("workspace.example.progress")}`;
    progressFill.style.width = `${((stepIndex + 1) / steps.length) * 100}%`;
    progressLabel.textContent = `${stepIndex + 1} / ${steps.length}`;
    previousButton.disabled = stepIndex === 0;
    nextButton.textContent = stepIndex === steps.length - 1 ? t("workspace.example.finish") : `${t("workspace.example.next")}  →`;
    galleryKeyHandlers.forEach(handler => document.removeEventListener("keydown", handler, true));
    galleryKeyHandlers.length = 0;
    backdrop.querySelectorAll(".usage-demo-lightbox").forEach(node => node.remove());
    content.replaceChildren(...steps[stepIndex]());
  }

  previousButton.onclick = () => { if (stepIndex > 0) { stepIndex -= 1; renderStep(); } };
  nextButton.onclick = () => {
    if (stepIndex < steps.length - 1) { stepIndex += 1; renderStep(); }
    else close(true);
  };
  replayButton.onclick = renderStep;
  closeButton.onclick = () => close();
  backdrop.addEventListener("click", event => { if (event.target === backdrop) close(); });
  const onKeyDown = event => {
    if (event.key === "Escape") close();
    if (event.key === "ArrowRight" && stepIndex < steps.length - 1) { stepIndex += 1; renderStep(); }
    if (event.key === "ArrowLeft" && stepIndex > 0) { stepIndex -= 1; renderStep(); }
  };
  document.addEventListener("keydown", onKeyDown);

  function close(completed = false) {
    if (closed) return;
    closed = true;
    backdrop.remove();
    document.removeEventListener("keydown", onKeyDown);
    galleryKeyHandlers.forEach(handler => document.removeEventListener("keydown", handler, true));
    galleryKeyHandlers.length = 0;
    onClose?.({ completed });
  }
  function refresh() {
    if (closed) return;
    closeButton.setAttribute("aria-label", t("workspace.example.close"));
    headerEyebrow.textContent = `${t("workspace.example.kicker")} · ${stepIndex + 1} / ${steps.length}`;
    replayButton.textContent = t("workspace.example.replay");
    previousButton.textContent = t("workspace.example.previous");
    stepNav.setAttribute("aria-label", t("workspace.example.progress"));
    renderStep();
  }
  refresh();
  return { root: backdrop, close, focus: () => dialog.focus(), refresh };
}
