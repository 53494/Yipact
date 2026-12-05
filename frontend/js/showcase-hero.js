(function () {
  const hero = document.querySelector('#hero-intro');
  const container = hero?.querySelector('.hero-canvas-container');
  if (!hero || !container) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const coarsePointer = window.matchMedia('(pointer: coarse)');
  const canInteract = !reducedMotion.matches && !coarsePointer.matches;
  let scene;
  let camera;
  let renderer;
  let globe;
  let material;
  let geometry;
  let colorMap;
  let normalMap;
  let specularMap;
  let animationId = 0;
  let isVisible = true;
  let destroyed = false;
  let cursorFrame = 0;
  let cursorX = -40;
  let cursorY = -40;
  let cursorTargetX = -40;
  let cursorTargetY = -40;
  let cursorAngle = 0;
  let cursorTargetAngle = 0;
  let hasPointer = false;

  const raycaster = window.THREE ? new THREE.Raycaster() : null;
  const pointerNdc = window.THREE ? new THREE.Vector2(-2, -2) : null;
  const pointerWorld = window.THREE ? new THREE.Vector3() : null;
  const pointerTarget = window.THREE ? new THREE.Vector3() : null;
  let pointerOnGlobe = false;

  const uniforms = window.THREE ? {
    uPointerWorld: { value: new THREE.Vector3() },
    uPointerActive: { value: 0 },
    uTime: { value: 0 }
  } : null;

  const liquidCanvas = document.createElement('canvas');
  liquidCanvas.className = 'liquid-surface';
  liquidCanvas.setAttribute('aria-hidden', 'true');
  const liquidContext = liquidCanvas.getContext('2d', { alpha: true });
  if (canInteract && liquidContext) container.appendChild(liquidCanvas);
  const liquidRipples = [];
  let liquidDpr = 1;
  let liquidWidth = 0;
  let liquidHeight = 0;
  let lastRippleX = -1000;
  let lastRippleY = -1000;

  let cursor = null;
  if (canInteract) {
    cursor = document.createElement('div');
    cursor.className = 'liquid-cursor';
    cursor.setAttribute('aria-hidden', 'true');
    cursor.innerHTML = '<span class="cursor-arrow-body"><svg viewBox="0 0 32 28" focusable="false"><path d="M30.2 11.7c2.4 1.1 2.4 3.5 0 4.6L5.6 27.1c-2.8 1.2-5.5-1.5-4-4.1l7.9-7.6a2 2 0 0 0 0-2.8L1.6 5C.1 2.4 2.8-.3 5.6.9Z"/></svg></span>';
    document.body.appendChild(cursor);
  }

  function markTextureColor(texture) {
    if (!texture) return;
    if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    else if ('encoding' in texture && THREE.sRGBEncoding) texture.encoding = THREE.sRGBEncoding;
  }

  function renderOnce() {
    if (renderer && scene && camera && !destroyed) renderer.render(scene, camera);
  }

  function initThree() {
    if (!window.THREE) return false;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
      renderer.toneMapping = THREE.ReinhardToneMapping;
      renderer.toneMappingExposure = 0.66;
      if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) renderer.outputColorSpace = THREE.SRGBColorSpace;
      else if ('outputEncoding' in renderer && THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
      container.insertBefore(renderer.domElement, container.firstChild);

      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.set(0, 0, 5);

      const loader = new THREE.TextureLoader();
      colorMap = loader.load('assets/showcase/earth_atmos_2048.jpg', texture => {
        markTextureColor(texture);
        renderOnce();
      });
      normalMap = loader.load('assets/showcase/earth_normal_2048.jpg', renderOnce);
      specularMap = loader.load('assets/showcase/earth_specular_2048.jpg', renderOnce);

      geometry = new THREE.SphereGeometry(1.5, 64, 64);
      material = new THREE.MeshPhongMaterial({
        map: colorMap,
        normalMap,
        specularMap,
        color: new THREE.Color(0xc4cbd0),
        specular: new THREE.Color(0x080b0d),
        shininess: 5
      });

      material.onBeforeCompile = shader => {
        shader.uniforms.uPointerWorld = uniforms.uPointerWorld;
        shader.uniforms.uPointerActive = uniforms.uPointerActive;
        shader.uniforms.uTime = uniforms.uTime;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <common>',
          '#include <common>\nvarying vec3 vHeroWorldPosition;'
        ).replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nvHeroWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <common>',
          '#include <common>\nuniform vec3 uPointerWorld;\nuniform float uPointerActive;\nuniform float uTime;\nvarying vec3 vHeroWorldPosition;'
        ).replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          vec3 heroViewDir = normalize(cameraPosition - vHeroWorldPosition);
          float heroFresnel = clamp(1.0 - dot(heroViewDir, normal), 0.0, 1.0);
          vec3 heroRim = vec3(0.32, 0.60, 0.78) * pow(heroFresnel, 3.35) * 0.19;
          float heroDistance = distance(vHeroWorldPosition, uPointerWorld);
          float heroWake = sin(heroDistance * 8.0 - uTime * 3.2) * exp(-heroDistance * 2.2);
          heroWake = max(0.0, heroWake) * uPointerActive * 0.17;
          gl_FragColor.rgb += heroRim + vec3(0.88, 0.95, 1.0) * heroWake;`
        );
      };

      globe = new THREE.Mesh(geometry, material);
      globe.scale.setScalar(1);
      globe.position.set(0, -1.12, 0);
      globe.rotation.set(-0.04, 4.2, 0);
      scene.add(globe);

      scene.add(new THREE.AmbientLight(0xffffff, 0.14));
      const mainLight = new THREE.DirectionalLight(0xffffff, 0.4);
      mainLight.position.set(5, 2.4, 5);
      scene.add(mainLight);
      return true;
    } catch (error) {
      if (renderer) renderer.dispose();
      renderer = null;
      return false;
    }
  }

  const hasWebGL = initThree();

  function resize() {
    const rect = container.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    if (renderer && camera) {
      const cap = width < 768 ? 1.25 : 1.6;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, cap));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      if (globe) {
        const desktop = Math.max(0, Math.min(1, (width - 760) / 440));
        const fov = THREE.MathUtils.degToRad(camera.fov / 2);
        const desktopScale = Math.max(1.24, Math.min(1.68, Math.tan(fov) * camera.position.z * (width * .72 / height) / 1.5));
        const globeScale = 1 + (desktopScale - 1) * desktop;
        globe.scale.setScalar(globeScale);
        globe.position.y = -1.12 + ((.38 - 1.5 * globeScale) + 1.12) * desktop;
      }
      renderOnce();
    }
    if (liquidContext && canInteract) {
      liquidDpr = Math.min(window.devicePixelRatio || 1, width < 768 ? 1.25 : 1.6);
      liquidWidth = width;
      liquidHeight = height;
      liquidCanvas.width = Math.round(width * liquidDpr);
      liquidCanvas.height = Math.round(height * liquidDpr);
      liquidContext.setTransform(liquidDpr, 0, 0, liquidDpr, 0, 0);
    }
  }

  function updateHeader() {
    const rect = hero.getBoundingClientRect();
    const headerHeight = document.querySelector('.sitehead')?.offsetHeight || 0;
    const openingRect = document.querySelector('#opening')?.getBoundingClientRect();
    const openingBlendActive = openingRect
      && openingRect.top <= headerHeight
      && openingRect.top > headerHeight - window.innerHeight * .22;
    document.body.classList.toggle('hero-active', (rect.top <= headerHeight && rect.bottom > headerHeight) || openingBlendActive);
    if (cursor && hasPointer) {
      const target = document.elementFromPoint(cursorTargetX, cursorTargetY);
      cursor.classList.toggle('cursor-on-light', !isDarkSurface(target));
    }
  }

  function parseBackgroundColor(value) {
    const channels = value?.match(/[\d.]+/g)?.map(Number);
    if (!channels || channels.length < 3) return null;
    return {
      red: channels[0],
      green: channels[1],
      blue: channels[2],
      alpha: channels.length > 3 ? channels[3] : 1
    };
  }

  function isDarkSurface(target) {
    if (!(target instanceof Element)) return false;
    if (target.closest('#hero-intro')) return true;
    if (target.closest('.sitehead')) return document.body.classList.contains('hero-active');

    let node = target;
    while (node && node !== document.documentElement) {
      const color = parseBackgroundColor(getComputedStyle(node).backgroundColor);
      if (color && color.alpha > .55) {
        const luminance = (color.red * .2126 + color.green * .7152 + color.blue * .0722) / 255;
        return luminance < .48;
      }
      node = node.parentElement;
    }
    return false;
  }

  function paintCursor() {
    cursorFrame = 0;
    if (!cursor) return;
    const dx = cursorTargetX - cursorX;
    const dy = cursorTargetY - cursorY;
    cursorX += dx * .34;
    cursorY += dy * .34;
    const angleDelta = ((cursorTargetAngle - cursorAngle + 540) % 360) - 180;
    cursorAngle += angleDelta * .2;
    const speed = Math.min(1, Math.hypot(dx, dy) / 75);
    cursor.style.setProperty('--cursor-stretch', (1 + speed * .2).toFixed(3));
    cursor.style.setProperty('--cursor-squash', (1 - speed * .08).toFixed(3));
    cursor.style.transform = `translate3d(${cursorX.toFixed(2)}px, ${cursorY.toFixed(2)}px, 0) rotate(${cursorAngle.toFixed(2)}deg)`;
    if (Math.abs(dx) > .15 || Math.abs(dy) > .15 || Math.abs(angleDelta) > .15) {
      cursorFrame = requestAnimationFrame(paintCursor);
    }
  }

  function hideCursor() {
    document.body.classList.remove('custom-cursor-active');
    cursor?.classList.remove('hover', 'pressed');
  }

  function pressCursor(event) {
    if (event.isPrimary !== false) cursor?.classList.add('pressed');
  }

  function releaseCursor() {
    cursor?.classList.remove('pressed');
  }

  function onPointerMove(event) {
    if (!canInteract) return;
    const heroRect = hero.getBoundingClientRect();
    const overHero = event.clientY >= heroRect.top && event.clientY <= heroRect.bottom;
    const target = document.elementFromPoint(event.clientX, event.clientY);

    if (cursor) {
      if (!hasPointer) {
        cursorX = event.clientX;
        cursorY = event.clientY;
        hasPointer = true;
      } else {
        const travelX = event.clientX - cursorTargetX;
        const travelY = event.clientY - cursorTargetY;
        if (Math.hypot(travelX, travelY) > 1.5) cursorTargetAngle = Math.atan2(travelY, travelX) * 180 / Math.PI;
      }
      cursorTargetX = event.clientX;
      cursorTargetY = event.clientY;
      document.body.classList.add('custom-cursor-active');
      cursor.classList.toggle('cursor-on-light', !isDarkSurface(target));
      cursor.classList.toggle('hover', Boolean(target?.closest('a, button, input, select, textarea, [role="button"]')));
      if (!cursorFrame) cursorFrame = requestAnimationFrame(paintCursor);
    }

    const rect = container.getBoundingClientRect();
    pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    if (overHero && liquidContext) {
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const travel = Math.hypot(x - lastRippleX, y - lastRippleY);
      if (travel > 40) {
        liquidRipples.push({ x, y, age: 0, life: 38, phase: Math.random() * Math.PI * 2 });
        if (liquidRipples.length > 8) liquidRipples.shift();
        lastRippleX = x;
        lastRippleY = y;
      }
    }
  }

  function drawLiquid(time) {
    if (!liquidContext || !canInteract) return;
    liquidContext.clearRect(0, 0, liquidWidth, liquidHeight);
    liquidContext.lineCap = 'round';

    for (let index = liquidRipples.length - 1; index >= 0; index -= 1) {
      const ripple = liquidRipples[index];
      ripple.age += 1;
      if (ripple.age >= ripple.life) {
        liquidRipples.splice(index, 1);
        continue;
      }
      const progress = ripple.age / ripple.life;
      const alpha = (1 - progress) * .075;
      const radius = 6 + progress * 52;
      liquidContext.beginPath();
      liquidContext.ellipse(ripple.x, ripple.y, radius, radius * .78, ripple.phase * .08, 0, Math.PI * 2);
      liquidContext.strokeStyle = `rgba(158, 220, 255, ${alpha})`;
      liquidContext.lineWidth = 1.2;
      liquidContext.stroke();
      liquidContext.beginPath();
      liquidContext.ellipse(ripple.x, ripple.y, radius * .72, radius * .54, 0, 0, Math.PI * 2);
      liquidContext.strokeStyle = `rgba(247, 247, 242, ${alpha * .58})`;
      liquidContext.lineWidth = .8;
      liquidContext.stroke();
    }
  }

  function frame(time) {
    animationId = 0;
    if (!isVisible || destroyed) return;

    if (hasWebGL && globe) {
      globe.rotation.y += 0.00048;
      uniforms.uTime.value = time * .001;
      raycaster.setFromCamera(pointerNdc, camera);
      const hit = raycaster.intersectObject(globe, false)[0];
      if (hit) {
        pointerTarget.copy(hit.point);
        pointerOnGlobe = true;
      } else {
        pointerOnGlobe = false;
      }
      pointerWorld.lerp(pointerTarget, .12);
      uniforms.uPointerWorld.value.copy(pointerWorld);
      uniforms.uPointerActive.value += ((pointerOnGlobe ? 1 : 0) - uniforms.uPointerActive.value) * .1;
      renderer.render(scene, camera);
    }
    drawLiquid(time);
    animationId = requestAnimationFrame(frame);
  }

  function startAnimation() {
    if (!reducedMotion.matches && isVisible && !animationId && !destroyed) {
      animationId = requestAnimationFrame(frame);
    } else if (reducedMotion.matches) {
      renderOnce();
    }
  }

  function stopAnimation() {
    if (animationId) cancelAnimationFrame(animationId);
    animationId = 0;
  }

  const visibilityObserver = new IntersectionObserver(entries => {
    isVisible = entries[0].isIntersecting;
    if (isVisible) startAnimation();
    else stopAnimation();
  });
  visibilityObserver.observe(hero);

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('scroll', updateHeader, { passive: true });
  if (canInteract) {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', pressCursor, { passive: true });
    window.addEventListener('pointerup', releaseCursor, { passive: true });
    window.addEventListener('pointercancel', releaseCursor, { passive: true });
    document.documentElement.addEventListener('pointerleave', hideCursor);
    window.addEventListener('blur', hideCursor);
    document.addEventListener('visibilitychange', hideCursor);
  }

  function cleanup() {
    destroyed = true;
    stopAnimation();
    if (cursorFrame) cancelAnimationFrame(cursorFrame);
    visibilityObserver.disconnect();
    resizeObserver.disconnect();
    window.removeEventListener('resize', resize);
    window.removeEventListener('scroll', updateHeader);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerdown', pressCursor);
    window.removeEventListener('pointerup', releaseCursor);
    window.removeEventListener('pointercancel', releaseCursor);
    document.documentElement.removeEventListener('pointerleave', hideCursor);
    window.removeEventListener('blur', hideCursor);
    document.removeEventListener('visibilitychange', hideCursor);
    cursor?.remove();
    liquidCanvas.remove();
    document.body.classList.remove('hero-active', 'custom-cursor-active');
    colorMap?.dispose();
    normalMap?.dispose();
    specularMap?.dispose();
    geometry?.dispose();
    material?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  }

  window.addEventListener('pagehide', cleanup, { once: true });
  resize();
  updateHeader();
  startAnimation();
})();
