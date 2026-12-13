/*
 * Content script injected on damoang.net.
 * Handles DOM extraction, reading highlights, SPA navigation, and page-ready detection.
 */
(() => {
  if (window.__DAMOANG_SORI_LOADED__) return;
  window.__DAMOANG_SORI_LOADED__ = true;

  const D = window.DamoangDOM;
  const HIGHLIGHT_CLASS = 'sori-reading-highlight';

  function isCloudflareChallenge() {
    if (document.title === 'Just a moment...') return true;
    return Boolean(document.querySelector('#challenge-form, #challenge-running, iframe[src*="challenges.cloudflare.com"]'));
  }

  function clearHighlight() {
    document.querySelectorAll('.' + HIGHLIGHT_CLASS).forEach(el => el.classList.remove(HIGHLIGHT_CLASS));
  }

  function highlightTarget(section, idx) {
    clearHighlight();
    let el = null;
    if (section === 'title') {
      el = document.querySelector('h1[data-slot="card-title"]') || document.querySelector('main h1');
    } else if (section === 'body' && idx >= 0) {
      el = document.querySelector(`[data-sori-body="${idx}"]`);
    } else if (section === 'comment' && idx >= 0) {
      el = document.querySelector(`[data-sori-comment="${idx}"]`);
    }
    if (!el) return;
    el.classList.add(HIGHLIGHT_CLASS);
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      el.scrollIntoView();
    }
  }

  function stripDomRefsFromPost(post) {
    document.querySelectorAll('[data-sori-body]').forEach(el => el.removeAttribute('data-sori-body'));
    document.querySelectorAll('[data-sori-comment]').forEach(el => el.removeAttribute('data-sori-comment'));
    const blocks = (post.blocks || []).map((b, i) => {
      if (b.el && b.el.setAttribute) b.el.setAttribute('data-sori-body', String(i));
      let src = b.src || '';
      try { if (src) src = new URL(src, location.href).href; } catch { src = ''; }
      return { type: b.type, text: b.text, src, width: b.width || 0, height: b.height || 0 };
    });
    const comments = (post.comments || []).map((c, i) => {
      const idx = c.index ?? i;
      if (c.el && c.el.setAttribute) c.el.setAttribute('data-sori-comment', String(idx));
      return { index: idx, id: c.id, author: c.author, isPostAuthor: c.isPostAuthor, depth: c.depth, text: c.text, hasImage: c.hasImage };
    });
    return { ...post, blocks, comments };
  }

  function waitForDomReady({ expectedType, prevUrl, prevFirstId, expectedId, timeoutMs = 15000 } = {}) {
    return new Promise(resolve => {
      let settleTimer = null;
      let readyKey = null;

      const check = () => {
        if (isCloudflareChallenge()) {
          cleanup();
          resolve({ ok: false, challenge: true, url: location.href });
          return;
        }
        const info = D.pageInfo(location.href, document);
        const rows = document.querySelectorAll('a.post-row');
        const firstId = rows[0] ? (rows[0].getAttribute('href') || '') : '';

        let ready = false;
        if (expectedType === 'post') {
          const hasTitle = Boolean(document.querySelector('h1[data-slot="card-title"]'));
          const hasProse = Boolean(document.querySelector('.prose'));
          const urlChanged = !prevUrl || location.href !== prevUrl;
          ready = hasTitle && hasProse && urlChanged && (!expectedId || info.postId === String(expectedId));
        } else if (expectedType === 'list-change') {
          ready = rows.length > 0 && (!prevFirstId || firstId !== prevFirstId);
        } else {
          ready = info.type === 'post'
            ? Boolean(document.querySelector('h1[data-slot="card-title"]') && document.querySelector('.prose'))
            : rows.length > 0;
        }

        if (!ready) {
          clearTimeout(settleTimer);
          settleTimer = null;
          readyKey = null;
          return;
        }
        const key = `${location.href}|${firstId}`;
        if (settleTimer && readyKey === key) return;
        clearTimeout(settleTimer);
        readyKey = key;
        settleTimer = setTimeout(() => {
          cleanup();
          resolve({ ok: true, url: location.href, pageInfo: D.pageInfo(location.href, document) });
        }, 300);
      };

      // Polling must not reset the settle timer. Mutations restart it, while the
      // independent deadline also handles pages that never become stable.
      const observer = new MutationObserver(() => {
        clearTimeout(settleTimer);
        settleTimer = null;
        check();
      });
      observer.observe(document.querySelector('main') || document.documentElement, { childList: true, subtree: true });
      const interval = setInterval(check, 250);
      const deadline = setTimeout(() => {
        cleanup();
        resolve({ ok: false, timeout: true, url: location.href, pageInfo: D.pageInfo(location.href, document) });
      }, timeoutMs);

      function cleanup() {
        clearTimeout(settleTimer);
        clearInterval(interval);
        clearTimeout(deadline);
        observer.disconnect();
      }
      check();
    });
  }

  async function navigateToPost(url, id) {
    const prevUrl = location.href;
    const targetRow = id
      ? Array.from(document.querySelectorAll('a.post-row[href]')).find(a => (a.getAttribute('href') || '').endsWith('/' + id))
      : null;
    if (targetRow) {
      targetRow.click();
      const res = await waitForDomReady({ expectedType: 'post', prevUrl, expectedId: id, timeoutMs: 8000 });
      if (res.ok || res.challenge) return res;
    }
    location.assign(url);
    return { ok: true, fullReload: true, url };
  }

  async function navigateToNextPage(page, slug) {
    const firstRow = document.querySelector('a.post-row[href]');
    const prevFirstId = firstRow ? firstRow.getAttribute('href') : '';
    const btn = D.findPageButton(document, page);
    if (btn) {
      btn.click();
      const res = await waitForDomReady({ expectedType: 'list-change', prevFirstId, timeoutMs: 3500 });
      if (res.ok || res.challenge) return { ...res, method: 'button' };
    }
    const targetSlug = slug || D.pageInfo(location.href, document).slug || 'free';
    const nextUrl = `${location.origin}/${targetSlug}?page=${page}`;
    location.assign(nextUrl);
    return { ok: true, fullReload: true, url: nextUrl, method: 'url' };
  }

  // Notify background/sidepanel when page initially loads
  chrome.runtime.sendMessage({
    type: 'SORI_PAGE_READY',
    url: location.href,
    pageType: D.pageInfo(location.href, document).type,
    challenge: isCloudflareChallenge()
  }).catch(() => {});

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'SORI_PING') {
      sendResponse({
        ok: true,
        url: location.href,
        challenge: isCloudflareChallenge(),
        pageInfo: D.pageInfo(location.href, document)
      });
      return;
    }

    if (msg.type === 'SORI_EXTRACT_LIST') {
      if (isCloudflareChallenge()) { sendResponse({ ok: false, challenge: true }); return; }
      const info = D.pageInfo(location.href, document);
      sendResponse({
        ok: true,
        url: location.href,
        pageInfo: info,
        board: D.boardName(document, info.slug),
        posts: D.listPosts(document, location.href),
        pagination: D.pagination(document)
      });
      return;
    }

    if (msg.type === 'SORI_EXTRACT_POST') {
      if (isCloudflareChallenge()) { sendResponse({ ok: false, challenge: true }); return; }
      const raw = D.extractPost(document, location.href, msg.options || {});
      sendResponse({
        ok: true,
        post: stripDomRefsFromPost(raw),
        nextTarget: D.nextTarget(document, raw.id, msg.nextOptions || { baseUrl: location.href }),
        pagination: D.pagination(document)
      });
      return;
    }

    if (msg.type === 'SORI_NEXT_TARGET') {
      if (isCloudflareChallenge()) { sendResponse({ ok: false, challenge: true }); return; }
      sendResponse({
        ok: true,
        nextTarget: D.nextTarget(document, msg.currentId || null, {
          skipRead: Boolean(msg.skipRead),
          visited: msg.visited || [],
          baseUrl: location.href
        }),
        pageInfo: D.pageInfo(location.href, document)
      });
      return;
    }

    if (msg.type === 'SORI_HIGHLIGHT') {
      highlightTarget(msg.section, msg.idx);
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'SORI_CLEAR_HIGHLIGHT') {
      clearHighlight();
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'SORI_NAVIGATE_POST') {
      clearHighlight();
      navigateToPost(msg.url, msg.id).then(sendResponse);
      return true;
    }

    if (msg.type === 'SORI_NAVIGATE_NEXT_PAGE') {
      clearHighlight();
      navigateToNextPage(msg.page, msg.slug).then(sendResponse);
      return true;
    }

    if (msg.type === 'SORI_WAIT_READY') {
      waitForDomReady(msg.options || {}).then(sendResponse);
      return true;
    }
  });
})();
