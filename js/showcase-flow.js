(function () {
  const section = document.querySelector('.opening.read-between');
  const quote = section?.querySelector('.quote-text');
  const stage = section?.querySelector('.rb-stage');
  const cards = Array.from(section?.querySelectorAll('.explain-card') || []);
  if (!section || !quote) return;
  const isTermsRipple = section.classList.contains('terms-ripple');

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const progressLine = document.querySelector('.reading-progress');
  const navLinks = Array.from(document.querySelectorAll('.chapter-nav a[href^="#"]'));
  const chapterIds = ['#cases-a', '#terms', '#cases-b', '#memo'];
  let glyphs = [];
  let origins = [];
  let frameId = 0;
  let destroyed = false;
  let introObserver = null;

  function makeGlyph(character) {
    const glyph = document.createElement('span');
    glyph.className = 'ripple-glyph';
    glyph.textContent = character;
    return glyph;
  }

  function makeGap() {
    const gap = document.createElement('span');
    gap.className = 'word-gap';
    gap.innerHTML = '&nbsp;';
    return gap;
  }

  function animateText(text, groupWords) {
    const fragment = document.createDocumentFragment();
    if (!groupWords) {
      Array.from(text).forEach(character => fragment.append(/\s/.test(character) ? makeGap() : makeGlyph(character)));
      return fragment;
    }

    text.split(/(\s+)/).filter(Boolean).forEach(token => {
      if (/^\s+$/.test(token)) {
        fragment.append(makeGap());
        return;
      }
      const word = document.createElement('span');
      word.className = 'plain-word';
      Array.from(token).forEach(character => word.append(makeGlyph(character)));
      fragment.append(word);
    });
    return fragment;
  }

  function wrapQuote() {
    Array.from(quote.childNodes).forEach(node => {
      if (node.nodeType === Node.TEXT_NODE) {
        node.replaceWith(animateText(node.textContent, true));
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        Array.from(node.childNodes).forEach(child => {
          if (child.nodeType === Node.TEXT_NODE) child.replaceWith(animateText(child.textContent, false));
        });
      }
    });
    glyphs = Array.from(quote.querySelectorAll('.ripple-glyph'));
  }

  function layoutGlyphs() {
    if (reducedMotion.matches) return;
    glyphs.forEach(glyph => {
      glyph.style.transform = 'none';
      glyph.style.opacity = '1';
    });
    const stageRect = stage.getBoundingClientRect();
    origins = glyphs.map(glyph => {
      const rect = glyph.getBoundingClientRect();
      return {
        x: rect.left - stageRect.left + rect.width / 2,
        y: rect.top - stageRect.top + rect.height / 2
      };
    });
  }

  function clamp(value) {
    return Math.max(0, Math.min(1, value));
  }

  function smooth(value) {
    const x = clamp(value);
    return x * x * (3 - 2 * x);
  }

  function spreadGlyphs(progress) {
    if (reducedMotion.matches || !origins.length) return;
    const raw = clamp((progress - (isTermsRipple ? .06 : .08)) / (isTermsRipple ? .42 : .5));
    const spread = isTermsRipple ? smooth(raw) : smooth(raw) * raw;
    const stageRect = stage.getBoundingClientRect();
    const isCompact = isTermsRipple && window.matchMedia('(max-width: 820px)').matches;
    const circleRadius = Math.min(stageRect.width * .32, stageRect.height * .39, 410);
    const radiusX = isCompact ? stageRect.width * .43 : isTermsRipple ? circleRadius : Math.min(stageRect.width * .47, 690);
    const radiusY = isCompact ? Math.min(stageRect.height * .2, 145) : isTermsRipple ? circleRadius : Math.min(window.innerHeight * .4, 405);
    const centerX = stageRect.width / 2;
    const centerY = isCompact ? stageRect.height * .34 : stageRect.height / 2;
    const focusFade = isTermsRipple ? smooth((progress - .5) / .22) : 0;

    glyphs.forEach((glyph, index) => {
      const angle = (isTermsRipple ? -Math.PI / 2 : -Math.PI * .62) + (index / Math.max(1, isTermsRipple ? glyphs.length : glyphs.length - 1)) * Math.PI * 2;
      const targetX = centerX + Math.cos(angle) * radiusX;
      const targetY = centerY + Math.sin(angle) * radiusY;
      const dx = (targetX - origins[index].x) * spread;
      const dy = (targetY - origins[index].y) * spread;
      const scaleX = 1 + Math.sin(angle * 2.7 + raw * 3) * spread * .34;
      const scaleY = 1 - Math.cos(angle * 2.1 - raw * 2) * spread * .18;
      const rotation = isTermsRipple
        ? (angle + Math.PI / 2) * 180 / Math.PI * spread
        : Math.sin(angle * 3.2) * spread * 17;
      glyph.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) rotate(${rotation.toFixed(1)}deg) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`;
      glyph.style.opacity = String(Math.max(.08, 1 - raw * (isTermsRipple ? .68 : .82) - focusFade * .22));
      glyph.style.setProperty('--ghost-x', `${(-Math.cos(angle) * spread * 13).toFixed(1)}px`);
      glyph.style.setProperty('--ghost-y', `${(-Math.sin(angle) * spread * 10).toFixed(1)}px`);
    });
  }

  function updateNavigation() {
    const threshold = (document.querySelector('.sitehead')?.offsetHeight || 0) + window.innerHeight * .3;
    let current = '';
    chapterIds.forEach(id => {
      const element = document.querySelector(id);
      if (element && element.getBoundingClientRect().top < threshold) current = id;
    });
    if (current === '#cases-b') current = '#cases-a';
    navLinks.forEach(link => {
      if (link.hash === current) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });

    const range = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    progressLine?.style.setProperty('--read', String(clamp(window.scrollY / range)));
  }

  function paint() {
    frameId = 0;
    if (destroyed) return;

    if (!reducedMotion.matches) {
      const rect = section.getBoundingClientRect();
      const travel = Math.max(1, rect.height - window.innerHeight);
      const progress = clamp(-rect.top / travel);
      const focusProgress = smooth((progress - (isTermsRipple ? .5 : .42)) / (isTermsRipple ? .2 : .3));
      const cardsProgress = smooth((progress - (isTermsRipple ? .68 : .58)) / (isTermsRipple ? .28 : .4));
      const orbitProgress = smooth((progress - .13) / .35);
      const orbitFade = 1 - smooth((progress - .78) / .18);
      const termNoteOpacity = 1 - smooth((progress - .12) / .2);
      section.style.setProperty('--focus-progress', focusProgress.toFixed(4));
      section.style.setProperty('--cards-progress', cardsProgress.toFixed(4));
      section.style.setProperty('--orbit-progress', orbitProgress.toFixed(4));
      section.style.setProperty('--orbit-fade', orbitFade.toFixed(4));
      section.style.setProperty('--term-note-opacity', termNoteOpacity.toFixed(4));
      cards.forEach((card, index) => {
        const cardStart = isTermsRipple ? .67 + index * .075 : .57 + index * .105;
        const cardProgress = smooth((progress - cardStart) / (isTermsRipple ? .19 : .17));
        card.style.setProperty('--card-progress', cardProgress.toFixed(4));
      });
      spreadGlyphs(progress);
    } else {
      section.style.setProperty('--focus-progress', '1');
      section.style.setProperty('--cards-progress', '1');
      section.style.setProperty('--orbit-progress', '1');
      section.style.setProperty('--orbit-fade', '.35');
      section.style.setProperty('--term-note-opacity', '1');
      cards.forEach(card => card.style.setProperty('--card-progress', '1'));
    }
    updateNavigation();
  }

  function schedule() {
    if (!frameId) frameId = requestAnimationFrame(paint);
  }

  function remeasure() {
    layoutGlyphs();
    schedule();
  }

  function cleanup() {
    destroyed = true;
    introObserver?.disconnect();
    if (frameId) cancelAnimationFrame(frameId);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', remeasure);
    window.visualViewport?.removeEventListener('resize', remeasure);
  }

  if (!reducedMotion.matches) wrapQuote();
  if (!reducedMotion.matches && 'IntersectionObserver' in window) {
    introObserver = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      section.classList.add('is-intro-visible');
      introObserver.disconnect();
    }, { threshold: .35 });
    introObserver.observe(section.querySelector('.ripple-kicker'));
  } else {
    section.classList.add('is-intro-visible');
  }
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', remeasure, { passive: true });
  window.visualViewport?.addEventListener('resize', remeasure, { passive: true });
  window.addEventListener('pagehide', cleanup, { once: true });

  if (document.fonts?.ready) document.fonts.ready.then(remeasure);
  else remeasure();

})();

(function () {
  const chapters = [
    ['#hero-intro', '首幕', true],
    ['#opening', '实机演示', false],
    ['#capabilities', '账期解读', false],
    ['.memo-section', '会谈纪要', false],
    ['.final-cta', '进入工作台', false]
  ].map(([selector, label, dark]) => ({ element: document.querySelector(selector), label, dark }));
  if (chapters.some(chapter => !chapter.element)) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const rail = document.createElement('nav');
  rail.className = 'scene-rail scene-rail-on-dark';
  rail.setAttribute('aria-label', '页面章节');
  let activeIndex = -1;
  let frame = 0;

  const buttons = chapters.map((chapter, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', `${index + 1} / ${chapters.length} ${chapter.label}`);
    button.addEventListener('click', () => chapter.element.scrollIntoView({
      behavior: reducedMotion.matches ? 'auto' : 'smooth',
      block: 'start'
    }));
    rail.appendChild(button);
    return button;
  });
  const indicator = document.createElement('span');
  indicator.className = 'scene-rail-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  rail.appendChild(indicator);
  document.body.appendChild(rail);

  function paint() {
    frame = 0;
    const range = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    rail.style.setProperty('--rail-progress', String(Math.max(0, Math.min(1, window.scrollY / range))));
    const probe = window.innerHeight * .48;
    let nextIndex = 0;
    let nearest = Infinity;
    chapters.forEach((chapter, index) => {
      const rect = chapter.element.getBoundingClientRect();
      if (rect.top <= probe && rect.bottom > probe) {
        nextIndex = index;
        nearest = -1;
        return;
      }
      if (nearest < 0) return;
      const distance = Math.min(Math.abs(rect.top - probe), Math.abs(rect.bottom - probe));
      if (distance < nearest) {
        nearest = distance;
        nextIndex = index;
      }
    });
    if (nextIndex === activeIndex) return;
    activeIndex = nextIndex;
    buttons.forEach((button, index) => {
      if (index === activeIndex) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
    rail.classList.toggle('scene-rail-on-dark', chapters[activeIndex].dark);
    rail.classList.remove('scene-rail-pulse');
    void rail.offsetWidth;
    rail.classList.add('scene-rail-pulse');
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  window.addEventListener('pagehide', () => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
  }, { once: true });
  paint();
})();

(function () {
  const motion = window.matchMedia('(prefers-reduced-motion: no-preference)');
  const root = document.documentElement;
  let observer = null;

  const groups = [
    ['#cases-a', ['.cf-title', '.cf-case']],
    ['#terms', ['.st-duration', '.st-term-copy', '.st-period', '.st-term-status']],
    ['#cases-b', ['.cf-title', '.cf-case']],
    ['#memo', ['.st-memo-lead', '.st-record', '.st-record-row', '.st-end']]
  ];

  function collectItems() {
    const items = [];
    groups.forEach(([sectionSelector, selectors]) => {
      const section = document.querySelector(sectionSelector);
      if (!section) return;
      let order = 0;
      selectors.forEach(selector => {
        section.querySelectorAll(selector).forEach(item => {
          if (item.classList.contains('motion-item')) return;
          item.classList.add('motion-item');
          item.style.setProperty('--motion-delay', `${(order % 3) * 55}ms`);
          if (item.classList.contains('cf-case')) {
            item.style.setProperty('--motion-tilt', `${order % 2 ? .55 : -.55}deg`);
          }
          items.push(item);
          order += 1;
        });
      });
    });
    return items;
  }

  function disable() {
    observer?.disconnect();
    observer = null;
    root.classList.remove('scene-motion-ready');
    document.querySelectorAll('.motion-item').forEach(item => item.classList.add('motion-in'));
  }

  function enable() {
    if (!motion.matches || observer) return;
    const items = collectItems();
    if (!('IntersectionObserver' in window)) {
      items.forEach(item => item.classList.add('motion-in'));
      return;
    }
    const inViewport = item => {
      const rect = item.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < window.innerHeight;
    };
    items.forEach(item => item.classList.toggle('motion-in', inViewport(item)));
    observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('motion-in');
        observer.unobserve(entry.target);
      });
    }, { threshold: .08, rootMargin: '0px 0px -10% 0px' });
    items.forEach(item => observer.observe(item));
    root.classList.add('scene-motion-ready');
    requestAnimationFrame(() => {
      items.forEach(item => {
        if (inViewport(item)) item.classList.add('motion-in');
      });
    });
  }

  function reset() {
    if (motion.matches) enable();
    else disable();
  }

  motion.addEventListener('change', reset);
  window.addEventListener('pagehide', () => observer?.disconnect(), { once: true });
  reset();
})();
