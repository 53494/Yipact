(() => {
  const video = document.querySelector('#product-demo');
  const stage = document.querySelector('.demo-stage');
  const centerPlay = document.querySelector('.video-center-play');
  const playButton = document.querySelector('.control-play');
  const soundButton = document.querySelector('.control-sound');
  const replayButton = document.querySelector('.control-replay');
  const progress = document.querySelector('.video-progress');
  const timeLabel = document.querySelector('.video-time');
  const demoLabel = document.querySelector('[data-demo-label]');
  const chapterButtons = Array.from(document.querySelectorAll('.demo-chapters button'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!video || !stage) return;

  const chapters = [
    { time: 0, label: '准备会谈' },
    { time: 17, label: '双语沟通' },
    { time: 29, label: '潜台词 · 风险 · 建议追问' },
    { time: 44, label: 'AI 整理与导出' }
  ];
  let autoStarted = false;

  const format = seconds => {
    const value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
  };

  function activeChapter() {
    let active = 0;
    chapters.forEach((chapter, index) => {
      if (video.currentTime >= chapter.time) active = index;
    });
    chapterButtons.forEach((button, index) => button.classList.toggle('is-active', index === active));
    if (demoLabel) demoLabel.textContent = chapters[active].label;
  }

  function paint() {
    const duration = Number.isFinite(video.duration) ? video.duration : 55;
    const ratio = duration ? video.currentTime / duration : 0;
    progress?.style.setProperty('--video-progress', String(ratio));
    progress?.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    if (timeLabel) timeLabel.textContent = `${format(video.currentTime)} / ${format(duration)}`;
    stage.classList.toggle('is-playing', !video.paused && !video.ended);
    if (playButton) playButton.firstElementChild.textContent = video.paused ? '播放' : '暂停';
    activeChapter();
  }

  async function play() {
    try {
      await video.play();
    } catch (_) {
      stage.classList.remove('is-playing');
    }
    paint();
  }

  function togglePlay() {
    if (video.paused || video.ended) play();
    else video.pause();
  }

  centerPlay?.addEventListener('click', togglePlay);
  playButton?.addEventListener('click', togglePlay);
  replayButton?.addEventListener('click', () => {
    video.currentTime = 0;
    play();
  });
  soundButton?.addEventListener('click', () => {
    video.muted = !video.muted;
    soundButton.firstElementChild.textContent = video.muted ? '静音' : '有声';
    soundButton.setAttribute('aria-label', video.muted ? '开启声音' : '关闭声音');
  });
  chapterButtons.forEach(button => button.addEventListener('click', () => {
    video.currentTime = Number(button.dataset.time || 0);
    play();
  }));

  function seek(event) {
    const rect = progress.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    video.currentTime = ratio * (video.duration || 55);
    paint();
  }
  progress?.addEventListener('click', seek);
  progress?.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    video.currentTime = Math.max(0, Math.min(video.duration || 55, video.currentTime + (event.key === 'ArrowRight' ? 5 : -5)));
  });

  video.addEventListener('timeupdate', paint);
  video.addEventListener('play', paint);
  video.addEventListener('pause', paint);
  video.addEventListener('ended', paint);
  video.addEventListener('loadedmetadata', paint);

  const videoObserver = new IntersectionObserver(entries => {
    const visible = entries[0]?.isIntersecting;
    if (visible && !autoStarted && !reducedMotion.matches) {
      autoStarted = true;
      video.muted = true;
      play();
    } else if (!visible && !video.paused) {
      video.pause();
    }
  }, { threshold: .45 });
  videoObserver.observe(stage);

  const reveals = Array.from(document.querySelectorAll('.reveal-item'));
  if ('IntersectionObserver' in window && !reducedMotion.matches) {
    const revealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        revealObserver.unobserve(entry.target);
      });
    }, { threshold: .12, rootMargin: '0px 0px -8% 0px' });
    reveals.forEach(item => revealObserver.observe(item));
  } else {
    reveals.forEach(item => item.classList.add('is-visible'));
  }

  const progressLine = document.querySelector('.reading-progress');
  const capabilitySection = document.querySelector('.capability-section');
  const capabilityVisual = document.querySelector('[data-capability-visual]');
  const capabilitySteps = Array.from(document.querySelectorAll('[data-insight]'));
  const capabilityRail = Array.from(document.querySelectorAll('[data-capability-jump]'));
  const memoSection = document.querySelector('.memo-section');
  const memoProcess = document.querySelector('.memo-process');
  let capabilityIndex = -1;
  let memoAutoProgress = 0;
  let memoAutoFrame = 0;
  let memoAutoStarted = false;

  function updateCapabilities() {
    if (!capabilitySection || !capabilityVisual || reducedMotion.matches) return;
    const rect = capabilitySection.getBoundingClientRect();
    const travel = Math.max(1, capabilitySection.offsetHeight - window.innerHeight);
    const progress = Math.max(0, Math.min(.999, -rect.top / travel));
    const nextIndex = Math.min(2, Math.floor(progress * 3));
    if (nextIndex === capabilityIndex) return;
    capabilityIndex = nextIndex;
    capabilityVisual.dataset.capability = String(nextIndex);
    capabilitySteps.forEach((step, index) => {
      step.classList.toggle('is-active', index === nextIndex);
      step.classList.toggle('is-past', index < nextIndex);
      step.classList.toggle('is-future', index > nextIndex);
    });
    capabilityRail.forEach((step, index) => step.classList.toggle('is-active', index === nextIndex));
  }

  capabilityRail.forEach((button, index) => button.addEventListener('click', () => {
    if (!capabilitySection) return;
    const travel = capabilitySection.offsetHeight - window.innerHeight;
    window.scrollTo({ top: capabilitySection.offsetTop + travel * ((index + .5) / 3), behavior: reducedMotion.matches ? 'auto' : 'smooth' });
  }));

  function updateMemo() {
    if (!memoSection || !memoProcess) return;
    const rect = memoSection.getBoundingClientRect();
    const travel = Math.max(1, memoSection.offsetHeight - window.innerHeight);
    const scrollProgress = Math.max(0, Math.min(1, -rect.top / travel));
    const raw = Math.max(scrollProgress, memoAutoProgress);
    const bubbles = Array.from(memoProcess.querySelectorAll('.memo-source span'));
    bubbles.forEach((bubble, index) => {
      const start = .04 + index * .105;
      const bubbleProgress = Math.max(0, Math.min(1, (raw - start) / .09));
      bubble.style.setProperty('--bubble-progress', String(bubbleProgress));
    });
    const collapse = Math.max(0, Math.min(1, (raw - .53) / .16));
    const documentProgress = Math.max(0, Math.min(1, (raw - .65) / .22));
    const peak = Math.max(0, 1 - Math.abs(raw - .61) / .08);
    memoProcess.style.setProperty('--memo-collapse', String(collapse));
    memoProcess.style.setProperty('--memo-document-progress', String(documentProgress));
    memoProcess.style.setProperty('--memo-peak', String(Math.max(0, peak)));
    memoProcess.style.setProperty('--memo-mid', String(Math.min(1, Math.abs(raw - .61) / .08)));
  }

  function startMemoAutoplay() {
    if (memoAutoStarted || reducedMotion.matches || !memoProcess) return;
    memoAutoStarted = true;
    let startedAt = 0;
    const autoplay = timestamp => {
      if (!startedAt) startedAt = timestamp;
      const elapsed = Math.max(0, timestamp - startedAt - 350);
      if (elapsed <= 3200) memoAutoProgress = (elapsed / 3200) * .5;
      else if (elapsed <= 4100) memoAutoProgress = .5;
      else memoAutoProgress = Math.min(.93, .5 + ((elapsed - 4100) / 1800) * .43);
      updateMemo();
      if (memoAutoProgress < .93) memoAutoFrame = requestAnimationFrame(autoplay);
      else memoAutoFrame = 0;
    };
    memoAutoFrame = requestAnimationFrame(autoplay);
  }

  const memoObserver = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      startMemoAutoplay();
      memoObserver.disconnect();
    }
  }, { threshold: .42, rootMargin: '-5% 0px' });
  if (memoProcess) memoObserver.observe(memoProcess);

  let frame = 0;
  function updatePageProgress() {
    frame = 0;
    const range = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    progressLine?.style.setProperty('--read', String(Math.max(0, Math.min(1, window.scrollY / range))));
    updateCapabilities();
    updateMemo();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(updatePageProgress);
  }
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('pagehide', () => {
    videoObserver.disconnect();
    memoObserver.disconnect();
    if (frame) cancelAnimationFrame(frame);
    if (memoAutoFrame) cancelAnimationFrame(memoAutoFrame);
  }, { once: true });
  paint();
  updatePageProgress();
  if (reducedMotion.matches) {
    memoProcess?.style.setProperty('--memo-collapse', '1');
    memoProcess?.style.setProperty('--memo-document-progress', '1');
    memoProcess?.querySelectorAll('.memo-source span').forEach(bubble => bubble.style.setProperty('--bubble-progress', '1'));
  }
})();
