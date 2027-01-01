(() => {
  if (window.__MEDIA_PIP_LOADED__) return;
  window.__MEDIA_PIP_LOADED__ = true;

  const DEFAULT_SETTINGS = {
    showHoverButton: true,
    enableShortcut: true,
    sizePreset: 'medium',
    lastWidth: 640,
    lastHeight: 360,
    allowVideoPipFallback: true
  };

  const SIZE_PRESETS = {
    small: { width: 480, height: 270 },
    medium: { width: 640, height: 360 },
    large: { width: 800, height: 450 }
  };

  const SITE_ADAPTERS = [
    {
      name: 'Netflix',
      match: (h) => h.includes('netflix.com'),
      selectors: [
        '.watch-video--player-view',
        '[data-uia="player"]',
        '.watch-video',
        '.VideoContainer'
      ]
    },
    {
      name: 'Disney+',
      match: (h) => h.includes('disneyplus.com'),
      selectors: [
        'disney-web-player',
        '.btm-media-player',
        '#hudson-wrapper',
        '[data-testid="web-player"]',
        '.video-player-container'
      ]
    },
    {
      name: 'YouTube',
      match: (h) => h.includes('youtube.com') || h.includes('youtu.be'),
      selectors: ['#movie_player', '.html5-video-player']
    },
    {
      name: 'Prime Video',
      match: (h) => h.includes('primevideo.com') || h.includes('amazon.'),
      selectors: ['.webPlayerSDKContainer', '.dv-player-fullscreen', '#dv-web-player']
    },
    {
      name: 'Apple TV+',
      match: (h) => h.includes('tv.apple.com'),
      selectors: ['apple-tv-plus-player', '.video-player-container']
    },
    {
      name: 'TVING',
      match: (h) => h.includes('tving.com'),
      selectors: ['.player-wrap', '[class*="PlayerContainer"]', '.video-player']
    },
    {
      name: 'Wavve',
      match: (h) => h.includes('wavve.com'),
      selectors: ['.player-area', '#player', '.video-js']
    },
    {
      name: 'Coupang Play',
      match: (h) => h.includes('coupangplay.com'),
      selectors: ['.video-js', '[class*="Player"]']
    },
    {
      name: 'Watcha',
      match: (h) => h.includes('watcha.com'),
      selectors: ['[class*="Player"]']
    },
    {
      name: 'CHZZK',
      match: (h) => h.includes('chzzk.naver.com'),
      selectors: ['#live_player_layout', '.pzp-pc']
    },
    {
      name: 'Twitch',
      match: (h) => h.includes('twitch.tv'),
      selectors: ['.video-player__container', '.video-player']
    }
  ];

  let settings = { ...DEFAULT_SETTINGS };
  let pipState = {
    isOpen: false,
    mode: null, // 'document' | 'video'
    pipWindow: null,
    playerEl: null,
    videoEl: null,
    originalParent: null,
    originalNextSibling: null,
    placeholderEl: null,
    headObserver: null,
    resizeTimer: null
  };

  // Load initial settings
  chrome.storage.local.get('mediaPipSettings').then((res) => {
    if (res?.mediaPipSettings) {
      settings = { ...DEFAULT_SETTINGS, ...res.mediaPipSettings };
      if (!settings.showHoverButton) hideHoverButton();
    }
  }).catch(() => {});

  function getSiteAdapter() {
    const host = location.hostname.toLowerCase();
    return SITE_ADAPTERS.find((a) => a.match(host)) || null;
  }

  function getSiteName() {
    const adapter = getSiteAdapter();
    return adapter ? adapter.name : location.hostname.replace(/^www\./, '') || 'Web Page';
  }

  // Recursively collect all <video> elements across light DOM and open Shadow DOMs
  function findVideosInTree(root, out = []) {
    if (!root) return out;
    try {
      const videos = root.querySelectorAll('video');
      for (const v of videos) out.push(v);

      const all = root.querySelectorAll('*');
      for (const el of all) {
        if (el.shadowRoot) {
          findVideosInTree(el.shadowRoot, out);
        }
      }
    } catch {
      // Ignore inaccessible nodes
    }
    return out;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 68) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity) > 0;
  }

  function scoreVideo(video) {
    if (!isElementVisible(video)) return -1;
    const rect = video.getBoundingClientRect();
    let score = rect.width * rect.height;
    if (!video.paused && !video.ended) score += 5000000;
    if (video.readyState >= 2) score += 1000000;
    if (video.currentSrc || video.srcObject) score += 500000;
    return score;
  }

  function findBestVideo() {
    const videos = findVideosInTree(document);
    let best = null;
    let bestScore = -1;
    for (const v of videos) {
      const s = scoreVideo(v);
      if (s > bestScore) {
        bestScore = s;
        best = v;
      }
    }
    return best;
  }

  // Walk up from a node inside a ShadowRoot to the outermost light-DOM shadow host
  function getLightDomAnchor(el) {
    let cur = el;
    while (cur && cur.getRootNode() instanceof ShadowRoot) {
      cur = cur.getRootNode().host;
    }
    return cur;
  }

  function findPlayerContainer(video) {
    const adapter = getSiteAdapter();
    if (adapter) {
      for (const sel of adapter.selectors) {
        const candidates = document.querySelectorAll(sel);
        for (const c of candidates) {
          if (!isElementVisible(c)) continue;
          // Ensure this container actually holds a video (in light or shadow DOM)
          const innerVideos = findVideosInTree(c);
          if (innerVideos.length > 0 && (!video || innerVideos.includes(video))) {
            return c;
          }
        }
      }
    }

    if (!video) return null;

    // Generic heuristic: climb up from the light-DOM anchor of <video>
    const anchor = getLightDomAnchor(video);
    if (!anchor || anchor === document.body || anchor === document.documentElement) {
      return video;
    }

    const vRect = anchor.getBoundingClientRect();
    const playerPattern = /(player|video-js|plyr|jwplayer|shaka|vjs|watch-video|media-player)/i;

    let best = anchor;
    let cur = anchor.parentElement;
    let depth = 0;

    while (cur && cur !== document.body && cur !== document.documentElement && depth < 8) {
      const r = cur.getBoundingClientRect();
      const similarSize =
        r.width >= vRect.width * 0.9 &&
        r.height >= vRect.height * 0.9 &&
        r.width <= vRect.width * 1.35 &&
        r.height <= vRect.height * 1.35;

      const idClass = `${cur.id || ''} ${typeof cur.className === 'string' ? cur.className : ''}`;
      if (similarSize) {
        best = cur;
        if (playerPattern.test(idClass)) {
          break;
        }
      } else if (playerPattern.test(idClass) && r.width <= window.innerWidth && r.height <= window.innerHeight) {
        best = cur;
        break;
      } else {
        break;
      }

      cur = cur.parentElement;
      depth++;
    }

    return best;
  }

  function getTargetDimensions() {
    if (settings.sizePreset === 'remember' && settings.lastWidth >= 280 && settings.lastHeight >= 160) {
      return {
        width: Math.round(settings.lastWidth),
        height: Math.round(settings.lastHeight)
      };
    }
    return SIZE_PRESETS[settings.sizePreset] || SIZE_PRESETS.medium;
  }

  function notifyBackgroundState(isOpen) {
    try {
      chrome.runtime.sendMessage({ type: 'PIP_STATE_CHANGED', isOpen });
    } catch {
      // Ignore if extension context invalidated
    }
  }

  function copyStyleNode(node, targetDoc) {
    if (node.tagName === 'LINK' && node.rel === 'stylesheet' && node.href) {
      const link = targetDoc.createElement('link');
      link.rel = 'stylesheet';
      link.href = node.href;
      if (node.media) link.media = node.media;
      if (node.crossOrigin) link.crossOrigin = node.crossOrigin;
      targetDoc.head.appendChild(link);
    } else if (node.tagName === 'STYLE') {
      const style = targetDoc.createElement('style');
      style.textContent = node.textContent;
      targetDoc.head.appendChild(style);
    }
  }

  function copyAllStylesheets(targetDoc) {
    // 1. Clone <link rel="stylesheet"> and <style> elements
    const nodes = document.querySelectorAll('link[rel="stylesheet"], style');
    for (const node of nodes) {
      copyStyleNode(node, targetDoc);
    }

    // 2. Copy adoptedStyleSheets if any
    try {
      if (document.adoptedStyleSheets && document.adoptedStyleSheets.length > 0) {
        for (const sheet of document.adoptedStyleSheets) {
          try {
            const cssText = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
            const style = targetDoc.createElement('style');
            style.textContent = cssText;
            targetDoc.head.appendChild(style);
          } catch {
            // Cross-origin sheet
          }
        }
      }
    } catch {
      // Ignore
    }

    // 3. Inject Media PiP layout override stylesheet
    const baseStyle = targetDoc.createElement('style');
    baseStyle.id = 'media-pip-base-style';
    baseStyle.textContent = `
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        height: 100% !important;
        overflow: hidden !important;
        background: #000 !important;
      }
      [data-media-pip-root="true"] {
        position: fixed !important;
        inset: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        max-width: 100vw !important;
        max-height: 100vh !important;
        min-width: 0 !important;
        min-height: 0 !important;
        margin: 0 !important;
        padding: 0 !important;
        transform: none !important;
        z-index: 1 !important;
        background: #000 !important;
      }
      [data-media-pip-root="true"] video {
        width: 100% !important;
        height: 100% !important;
        left: 0 !important;
        top: 0 !important;
        object-fit: contain !important;
      }
      /* Keep YouTube player container responsive inside PiP */
      #movie_player[data-media-pip-root="true"] .html5-video-container {
        width: 100% !important;
        height: 100% !important;
      }
      #media-pip-topbar {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 44px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        background: linear-gradient(180deg, rgba(15, 23, 42, 0.88) 0%, rgba(15, 23, 42, 0) 100%);
        z-index: 2147483647;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        user-select: none;
      }
      #media-pip-topbar.visible,
      #media-pip-topbar:hover {
        opacity: 1;
        pointer-events: auto;
      }
      #media-pip-topbar .mp-group {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      #media-pip-topbar button {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(15, 23, 42, 0.72);
        color: #f8fafc;
        border-radius: 7px;
        padding: 4px 9px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        backdrop-filter: blur(8px);
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      #media-pip-topbar button:hover {
        background: rgba(56, 189, 248, 0.28);
        border-color: rgba(56, 189, 248, 0.65);
      }
      #media-pip-topbar .mp-return-btn {
        background: rgba(56, 189, 248, 0.22);
        border-color: rgba(56, 189, 248, 0.55);
      }
    `;
    targetDoc.head.appendChild(baseStyle);
  }

  function createPipTopbar(pipWin) {
    const doc = pipWin.document;
    const bar = doc.createElement('div');
    bar.id = 'media-pip-topbar';

    const leftGroup = doc.createElement('div');
    leftGroup.className = 'mp-group';

    const getActiveVideo = () => {
      if (pipState.videoEl && pipState.videoEl.isConnected) return pipState.videoEl;
      const found = findVideosInTree(doc);
      if (found.length > 0) {
        pipState.videoEl = found[0];
        return found[0];
      }
      return null;
    };

    const playBtn = doc.createElement('button');
    playBtn.type = 'button';
    const syncPlayLabel = () => {
      const v = getActiveVideo();
      playBtn.textContent = v && !v.paused ? '⏸ Pause' : '▶ Play';
    };
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = getActiveVideo();
      if (!v) return;
      if (v.paused) v.play().catch(() => {});
      else v.pause();
      syncPlayLabel();
    });

    const backBtn = doc.createElement('button');
    backBtn.type = 'button';
    backBtn.textContent = '-10s';
    backBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = getActiveVideo();
      if (v) v.currentTime = Math.max(0, v.currentTime - 10);
    });

    const fwdBtn = doc.createElement('button');
    fwdBtn.type = 'button';
    fwdBtn.textContent = '+10s';
    fwdBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = getActiveVideo();
      if (v) v.currentTime = Math.min(v.duration || v.currentTime + 10, v.currentTime + 10);
    });

    const muteBtn = doc.createElement('button');
    muteBtn.type = 'button';
    const syncMuteLabel = () => {
      const v = getActiveVideo();
      muteBtn.textContent = v && v.muted ? '🔇 Unmute' : '🔊 Mute';
    };
    muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = getActiveVideo();
      if (!v) return;
      v.muted = !v.muted;
      syncMuteLabel();
    });

    leftGroup.append(playBtn, backBtn, fwdBtn, muteBtn);

    const rightGroup = doc.createElement('div');
    rightGroup.className = 'mp-group';

    const returnBtn = doc.createElement('button');
    returnBtn.type = 'button';
    returnBtn.className = 'mp-return-btn';
    returnBtn.textContent = 'Return to Tab';
    returnBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMediaPip();
    });
    rightGroup.append(returnBtn);

    bar.append(leftGroup, rightGroup);
    doc.body.appendChild(bar);

    syncPlayLabel();
    syncMuteLabel();

    let hideTimer = null;
    const revealBar = () => {
      syncPlayLabel();
      syncMuteLabel();
      bar.classList.add('visible');
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        bar.classList.remove('visible');
      }, 2200);
    };

    pipWin.addEventListener('mousemove', (e) => {
      if (e.clientY <= 60) {
        revealBar();
      }
    });

    pipWin.addEventListener('mouseleave', () => {
      clearTimeout(hideTimer);
      bar.classList.remove('visible');
    });

    // Keyboard shortcuts inside PiP window
    pipWin.addEventListener('keydown', (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.code === 'Escape' || (e.altKey && e.code === 'KeyP')) {
        e.preventDefault();
        closeMediaPip();
        return;
      }

      const v = getActiveVideo();
      if (!v) return;

      if (e.code === 'Space' || e.code === 'KeyK') {
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
        syncPlayLabel();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 5);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        v.currentTime = Math.min(v.duration || v.currentTime + 5, v.currentTime + 5);
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        v.muted = false;
        v.volume = Math.min(1, v.volume + 0.1);
        syncMuteLabel();
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        v.volume = Math.max(0, v.volume - 0.1);
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        v.muted = !v.muted;
        syncMuteLabel();
      }
    });
  }

  function createPlaceholder(playerEl) {
    const rect = playerEl.getBoundingClientRect();
    const el = document.createElement('div');
    el.setAttribute('data-media-pip-placeholder', 'true');
    el.style.cssText = `
      width: ${Math.max(rect.width, 320)}px;
      height: ${Math.max(rect.height, 180)}px;
      max-width: 100%;
      background: radial-gradient(circle at center, #1e293b 0%, #0f172a 100%);
      color: #f1f5f9;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      border-radius: 8px;
      box-sizing: border-box;
      padding: 20px;
      text-align: center;
    `;

    const title = document.createElement('div');
    title.textContent = 'Playing in Media PiP window';
    title.style.cssText = 'font-size: 16px; font-weight: 700; color: #f8fafc;';

    const desc = document.createElement('div');
    desc.textContent = 'Closing this tab will also close the PiP window.';
    desc.style.cssText = 'font-size: 12.5px; color: #94a3b8;';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Return to Tab';
    btn.style.cssText = `
      padding: 9px 16px;
      border-radius: 8px;
      border: 1px solid rgba(56, 189, 248, 0.5);
      background: rgba(56, 189, 248, 0.2);
      color: #38bdf8;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    `;
    btn.addEventListener('click', () => closeMediaPip());

    el.append(title, desc, btn);
    return el;
  }

  function restoreFromDocumentPip() {
    if (!pipState.isOpen || pipState.mode !== 'document') return;

    const { pipWindow, playerEl, originalParent, originalNextSibling, placeholderEl, headObserver, resizeTimer } = pipState;

    if (resizeTimer) clearTimeout(resizeTimer);
    if (headObserver) headObserver.disconnect();

    // Save last window dimensions
    if (pipWindow && !pipWindow.closed && pipWindow.outerWidth >= 280 && pipWindow.outerHeight >= 160) {
      settings.lastWidth = pipWindow.outerWidth;
      settings.lastHeight = pipWindow.outerHeight;
      chrome.storage.local.set({ mediaPipSettings: settings }).catch(() => {});
    }

    if (playerEl) {
      playerEl.removeAttribute('data-media-pip-root');
      try {
        if (originalParent && originalParent.isConnected) {
          if (originalNextSibling && originalNextSibling.parentNode === originalParent) {
            originalParent.insertBefore(playerEl, originalNextSibling);
          } else {
            originalParent.appendChild(playerEl);
          }
        }
      } catch (err) {
        console.warn('[Media PiP] Failed to restore player DOM:', err);
      }
    }

    if (placeholderEl && placeholderEl.parentNode) {
      placeholderEl.remove();
    }

    pipState = {
      isOpen: false,
      mode: null,
      pipWindow: null,
      playerEl: null,
      videoEl: null,
      originalParent: null,
      originalNextSibling: null,
      placeholderEl: null,
      headObserver: null,
      resizeTimer: null
    };

    notifyBackgroundState(false);

    // Trigger layout recalculation on the original page
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 60);
  }

  async function closeMediaPip() {
    if (!pipState.isOpen) return;

    if (pipState.mode === 'document') {
      const win = pipState.pipWindow;
      restoreFromDocumentPip();
      if (win && !win.closed) {
        try {
          win.close();
        } catch {
          // Ignore
        }
      }
    } else if (pipState.mode === 'video') {
      if (document.pictureInPictureElement) {
        try {
          await document.exitPictureInPicture();
        } catch {
          // Ignore
        }
      }
      pipState.isOpen = false;
      pipState.mode = null;
      notifyBackgroundState(false);
    }
  }

  async function openDocumentPip(video, playerEl) {
    const { width, height } = getTargetDimensions();

    const pipWin = await window.documentPictureInPicture.requestWindow({
      width,
      height,
      disallowReturnToOpener: false
    });

    pipWin.document.title = `${document.title} — Media PiP`;
    copyAllStylesheets(pipWin.document);

    // Mirror dynamically added styles (e.g., OTT subtitle styles)
    const headObserver = new MutationObserver((mutations) => {
      if (pipWin.closed) return;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'STYLE' || node.tagName === 'LINK')) {
            copyStyleNode(node, pipWin.document);
          }
        }
      }
    });
    headObserver.observe(document.head, { childList: true });

    const originalParent = playerEl.parentNode;
    const originalNextSibling = playerEl.nextSibling;
    const placeholderEl = createPlaceholder(playerEl);

    originalParent.insertBefore(placeholderEl, playerEl);
    playerEl.setAttribute('data-media-pip-root', 'true');
    pipWin.document.body.appendChild(playerEl);

    pipState = {
      isOpen: true,
      mode: 'document',
      pipWindow: pipWin,
      playerEl,
      videoEl: video,
      originalParent,
      originalNextSibling,
      placeholderEl,
      headObserver,
      resizeTimer: null
    };

    createPipTopbar(pipWin);
    hideHoverButton();
    hideLaunchPill();
    notifyBackgroundState(true);

    // Sync resize to opener so Netflix/YouTube/Disney+ recalculate subtitle & canvas sizes
    const triggerResize = () => {
      clearTimeout(pipState.resizeTimer);
      pipState.resizeTimer = setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
      }, 120);
    };
    pipWin.addEventListener('resize', triggerResize);
    setTimeout(() => window.dispatchEvent(new Event('resize')), 100);

    pipWin.addEventListener('pagehide', () => {
      restoreFromDocumentPip();
    });

    return { ok: true, isOpen: true, mode: 'document' };
  }

  async function openFallbackVideoPip(video) {
    if (!video || !document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function') {
      throw new Error('Picture-in-Picture is not supported in this browser.');
    }
    await video.requestPictureInPicture();
    pipState.isOpen = true;
    pipState.mode = 'video';
    pipState.videoEl = video;
    hideLaunchPill();
    notifyBackgroundState(true);

    video.addEventListener(
      'leavepictureinpicture',
      () => {
        if (pipState.mode === 'video') {
          pipState.isOpen = false;
          pipState.mode = null;
          notifyBackgroundState(false);
        }
      },
      { once: true }
    );

    return { ok: true, isOpen: true, mode: 'video' };
  }

  async function openMediaPip(preferredVideo = null) {
    if (pipState.isOpen) {
      await closeMediaPip();
      return { ok: true, isOpen: false };
    }

    const video = preferredVideo && isElementVisible(preferredVideo) ? preferredVideo : findBestVideo();
    if (!video) {
      showToast('No playable video found on this page.');
      return { ok: false, error: 'No playable video found on this page.' };
    }

    const playerEl = findPlayerContainer(video) || video;

    if ('documentPictureInPicture' in window) {
      try {
        return await openDocumentPip(video, playerEl);
      } catch (err) {
        if (err?.name === 'NotAllowedError') {
          showLaunchPill(video);
          return { ok: true, pendingUserGesture: true };
        }
        console.warn('[Media PiP] Document PiP failed:', err);
        if (settings.allowVideoPipFallback) {
          try {
            return await openFallbackVideoPip(video);
          } catch (fallbackErr) {
            if (fallbackErr?.name === 'NotAllowedError') {
              showLaunchPill(video);
              return { ok: true, pendingUserGesture: true };
            }
            return { ok: false, error: fallbackErr?.message || 'Failed to open PiP.' };
          }
        }
        return { ok: false, error: err?.message || 'Failed to open Document PiP.' };
      }
    }

    if (settings.allowVideoPipFallback) {
      try {
        return await openFallbackVideoPip(video);
      } catch (err) {
        if (err?.name === 'NotAllowedError') {
          showLaunchPill(video);
          return { ok: true, pendingUserGesture: true };
        }
        return { ok: false, error: err?.message || 'Failed to open Video PiP.' };
      }
    }

    return { ok: false, error: 'Document PiP is not supported in this browser.' };
  }

  // =========================================================================
  // Isolated Shadow DOM UI (Hover PiP Button, 1-Click Launch Pill, Toast)
  // =========================================================================
  let uiShadow = null;
  let hoverBtnEl = null;
  let launchPillEl = null;
  let toastEl = null;
  let hoveredVideo = null;
  let hoverHideTimer = null;
  let toastTimer = null;

  function ensureUiShadow() {
    if (uiShadow && uiShadow.host.isConnected) return uiShadow;

    const host = document.createElement('div');
    host.id = 'media-pip-ui-host';
    host.style.cssText = 'position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
    document.documentElement.appendChild(host);

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .hover-btn {
        position: fixed;
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 11px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.22);
        background: rgba(15, 23, 42, 0.78);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        backdrop-filter: blur(10px);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.38);
        opacity: 0;
        transform: translateY(-4px);
        transition: opacity 0.18s ease, transform 0.18s ease, background 0.15s ease;
      }
      .hover-btn.visible {
        opacity: 1;
        transform: translateY(0);
      }
      .hover-btn:hover {
        background: rgba(56, 189, 248, 0.88);
        color: #0f172a;
        border-color: rgba(56, 189, 248, 0.95);
      }
      .hover-btn svg {
        width: 14px;
        height: 14px;
        flex-shrink: 0;
      }

      .launch-pill {
        position: fixed;
        top: 20px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: auto;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(56, 189, 248, 0.6);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        font-weight: 600;
        backdrop-filter: blur(12px);
      }
      .launch-pill[hidden] {
        display: none;
      }
      .launch-pill .open-btn {
        border: none;
        border-radius: 999px;
        background: linear-gradient(135deg, #3b82f6, #38bdf8);
        color: #0f172a;
        font-weight: 700;
        font-size: 12.5px;
        padding: 6px 14px;
        cursor: pointer;
      }
      .launch-pill .close-btn {
        border: none;
        background: transparent;
        color: #94a3b8;
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
        padding: 2px 4px;
      }
      .launch-pill .close-btn:hover {
        color: #f8fafc;
      }

      .toast {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: none;
        background: rgba(15, 23, 42, 0.92);
        color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 10px;
        padding: 9px 15px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12.5px;
        font-weight: 500;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.4);
        opacity: 0;
        transition: opacity 0.2s ease;
      }
      .toast.visible {
        opacity: 1;
      }
    `;
    shadow.appendChild(style);

    hoverBtnEl = document.createElement('button');
    hoverBtnEl.type = 'button';
    hoverBtnEl.className = 'hover-btn';
    hoverBtnEl.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="2.5"></rect>
        <rect x="12" y="11" width="8" height="6" rx="1.2" fill="currentColor"></rect>
      </svg>
      <span>PiP</span>
    `;
    hoverBtnEl.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openMediaPip(hoveredVideo);
    });
    hoverBtnEl.addEventListener('mouseenter', () => {
      clearTimeout(hoverHideTimer);
    });
    hoverBtnEl.addEventListener('mouseleave', () => {
      scheduleHideHoverButton();
    });
    shadow.appendChild(hoverBtnEl);

    launchPillEl = document.createElement('div');
    launchPillEl.className = 'launch-pill';
    launchPillEl.hidden = true;
    const pillLabel = document.createElement('span');
    pillLabel.textContent = 'Media PiP Ready';
    const pillOpenBtn = document.createElement('button');
    pillOpenBtn.type = 'button';
    pillOpenBtn.className = 'open-btn';
    pillOpenBtn.textContent = 'Click to Open PiP';
    pillOpenBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetVideo = launchPillEl._targetVideo || null;
      hideLaunchPill();
      openMediaPip(targetVideo);
    });
    const pillCloseBtn = document.createElement('button');
    pillCloseBtn.type = 'button';
    pillCloseBtn.className = 'close-btn';
    pillCloseBtn.textContent = '×';
    pillCloseBtn.addEventListener('click', () => hideLaunchPill());
    launchPillEl.append(pillLabel, pillOpenBtn, pillCloseBtn);
    shadow.appendChild(launchPillEl);

    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    shadow.appendChild(toastEl);

    uiShadow = shadow;
    return shadow;
  }

  function showToast(msg) {
    ensureUiShadow();
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible');
    }, 2800);
  }

  function showLaunchPill(targetVideo) {
    ensureUiShadow();
    launchPillEl._targetVideo = targetVideo;
    launchPillEl.hidden = false;
  }

  function hideLaunchPill() {
    if (launchPillEl) {
      launchPillEl.hidden = true;
      launchPillEl._targetVideo = null;
    }
  }

  function hideHoverButton() {
    if (hoverBtnEl) {
      hoverBtnEl.classList.remove('visible');
    }
    hoveredVideo = null;
  }

  function scheduleHideHoverButton() {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      hideHoverButton();
    }, 2000);
  }

  let rafPending = false;
  let lastMouseX = 0;
  let lastMouseY = 0;

  function updateHoverButtonPosition() {
    rafPending = false;
    if (!settings.showHoverButton || pipState.isOpen) {
      hideHoverButton();
      return;
    }

    const videos = findVideosInTree(document);
    let matchedVideo = null;
    let matchedRect = null;

    for (const v of videos) {
      if (!isElementVisible(v)) continue;
      const r = v.getBoundingClientRect();
      if (lastMouseX >= r.left && lastMouseX <= r.right && lastMouseY >= r.top && lastMouseY <= r.bottom) {
        matchedVideo = v;
        matchedRect = r;
        break;
      }
    }

    if (!matchedVideo || !matchedRect) {
      if (hoverBtnEl && !hoverBtnEl.matches(':hover')) {
        hideHoverButton();
      }
      return;
    }

    ensureUiShadow();
    hoveredVideo = matchedVideo;

    const top = Math.max(12, Math.min(window.innerHeight - 44, matchedRect.top + 14));
    const right = Math.max(12, window.innerWidth - matchedRect.right + 14);
    hoverBtnEl.style.top = `${top}px`;
    hoverBtnEl.style.right = `${right}px`;
    hoverBtnEl.classList.add('visible');
    scheduleHideHoverButton();
  }

  window.addEventListener(
    'mousemove',
    (e) => {
      if (!settings.showHoverButton || pipState.isOpen) return;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      if (!rafPending) {
        rafPending = true;
        requestAnimationFrame(updateHoverButtonPosition);
      }
    },
    { passive: true }
  );

  // In-page keyboard shortcut: Alt+P (guaranteed user activation!)
  window.addEventListener('keydown', (e) => {
    if (!settings.enableShortcut) return;
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.code !== 'KeyP') return;

    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;

    e.preventDefault();
    openMediaPip();
  });

  // Restore cleanly if user navigates away or closes the tab
  window.addEventListener('beforeunload', () => {
    if (pipState.isOpen && pipState.mode === 'document') {
      closeMediaPip();
    }
  });

  // Message listener from background.js / popup.js
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'GET_STATUS') {
      const video = pipState.isOpen ? pipState.videoEl : findBestVideo();
      sendResponse({
        ok: true,
        supported: 'documentPictureInPicture' in window,
        isOpen: pipState.isOpen,
        mode: pipState.mode,
        hasVideo: Boolean(video),
        siteName: getSiteName()
      });
      return false;
    }

    if (message.type === 'TOGGLE_PIP') {
      openMediaPip()
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Failed to toggle PiP.' }));
      return true;
    }

    if (message.type === 'CLOSE_PIP') {
      closeMediaPip()
        .then(() => sendResponse({ ok: true, isOpen: false }))
        .catch((err) => sendResponse({ ok: false, error: err?.message }));
      return true;
    }

    if (message.type === 'SETTINGS_UPDATED' && message.settings) {
      settings = { ...DEFAULT_SETTINGS, ...message.settings };
      if (!settings.showHoverButton) hideHoverButton();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
