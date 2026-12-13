/*
 * Damoang DOM extraction. Pure functions over a Document so they can run both in the
 * content script (global `DamoangDOM`) and in Node tests (linkedom).
 * Selectors are verified against the saved pages in tests/fixtures.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DamoangDOM = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const KNOWN_BOARDS = {
    free: '자유게시판', explore: '모아보기', empathy: '공감글', new: '새소식', qa: '질문과 답변',
    qna: '질문과 답변', economy: '알뜰구매', tutorial: '사용기', lecture: '강좌와 팁',
    promotion: '직접홍보', giving: '나눔', groups: '소모임', group: '소모임', angmap: '앙지도',
    angtt: '앙티티', message: '마음메시지', notice: '공지사항'
  };
  const POST_PATH = /^\/((?:groups?\/[^/]+\/)?[^/]+)\/(\d+)\/?$/;

  const clean = s => String(s || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();

  function parseUrl(url) {
    try { return new URL(url, 'https://damoang.net'); } catch { return null; }
  }

  /** @returns {{type:'post'|'list'|'other', slug:string, postId:string, page:number}} */
  function pageInfo(url, doc) {
    const u = parseUrl(url);
    if (!u) return { type: 'other', slug: '', postId: '', page: 1 };
    const page = Math.max(1, parseInt(u.searchParams.get('page') || '1', 10) || 1);
    const m = u.pathname.match(POST_PATH);
    if (m) return { type: 'post', slug: m[1], postId: m[2], page };
    const seg = u.pathname.replace(/^\/|\/$/g, '');
    const hasRows = doc ? Boolean(doc.querySelector('a.post-row')) : Boolean(seg);
    if (seg && !seg.includes('/') && hasRows) return { type: 'list', slug: seg, postId: '', page };
    return { type: 'other', slug: seg, postId: '', page };
  }

  function boardName(doc, slug) {
    const h1 = Array.from(doc.querySelectorAll('h1')).find(h => h.querySelector('a[href]') && clean(h.textContent));
    const text = h1 && clean(h1.textContent);
    if (text && text.length < 30) return text;
    return KNOWN_BOARDS[String(slug).split('/')[0]] || '게시판';
  }

  function firstAuthor(scope) {
    const btn = scope && scope.querySelector('button[data-dropdown-menu-trigger], button[aria-haspopup="menu"]');
    return btn ? clean(btn.textContent) : '';
  }

  /** Regular (non-notice) rows of a board list. Notices are plain links, not `.post-row`. */
  function listPosts(doc, baseUrl) {
    return Array.from(doc.querySelectorAll('a.post-row[href]')).map(row => {
      const href = row.getAttribute('href') || '';
      const u = parseUrl(href.startsWith('http') ? href : new URL(href, baseUrl || 'https://damoang.net').href);
      const m = u && u.pathname.match(POST_PATH);
      if (!m) return null;
      const titleEl = row.querySelector('[data-post-title]');
      const title = clean(titleEl?.getAttribute('title') || titleEl?.textContent || row.textContent);
      const countLabel = row.querySelector('button.comment-count')?.getAttribute('aria-label') || '';
      const countMatch = countLabel.match(/(\d+)/) || clean(row.querySelector('button.comment-count')?.textContent).match(/(\d+)/);
      const meta = row.querySelector('.post-meta-text') || row;
      return {
        id: m[2], slug: m[1], url: u.origin + u.pathname, title,
        author: firstAuthor(meta) || firstAuthor(row),
        commentCount: countMatch ? Number(countMatch[1]) : 0,
        read: Boolean(titleEl && /read-dimmed/.test(titleEl.className || ''))
      };
    }).filter(Boolean);
  }

  function paginationRoot(doc) {
    return doc.querySelector('[aria-label="첫 페이지"]')?.parentElement || null;
  }

  function pagination(doc) {
    const box = paginationRoot(doc);
    if (!box) return { current: 1, hasNext: false };
    const buttons = Array.from(box.querySelectorAll('button'));
    const cur = buttons.find(b => b.getAttribute('aria-current') === 'page');
    const current = cur ? parseInt(clean(cur.textContent), 10) || 1 : 1;
    const numeric = buttons.find(b => clean(b.textContent) === String(current + 1) && !b.disabled && !b.hasAttribute('disabled'));
    const nextBtn = buttons.find(b => clean(b.textContent) === '다음' && !b.disabled && !b.hasAttribute('disabled'));
    return { current, hasNext: Boolean(numeric || nextBtn), numericIndex: numeric ? buttons.indexOf(numeric) : -1 };
  }

  /** Button element that moves to `page` (page number button), if rendered. */
  function findPageButton(doc, page) {
    const box = paginationRoot(doc);
    if (!box) return null;
    const buttons = Array.from(box.querySelectorAll('button'));
    return buttons.find(b => clean(b.textContent) === String(page) && !b.hasAttribute('disabled'))
      || (page === pagination(doc).current + 1 ? buttons.find(b => clean(b.textContent) === '다음' && !b.hasAttribute('disabled')) : null)
      || null;
  }

  /** Decide where to go after `currentId`. */
  function nextTarget(doc, currentId, { skipRead = false, visited = [], baseUrl } = {}) {
    const posts = listPosts(doc, baseUrl);
    const seen = new Set(visited.map(String));
    const ok = p => !seen.has(p.id) && !(skipRead && p.read);
    const idx = currentId ? posts.findIndex(p => p.id === String(currentId)) : -1;
    const candidates = idx >= 0 ? posts.slice(idx + 1) : posts;
    const hit = candidates.find(ok);
    if (hit) return { type: 'post', post: hit };
    const pg = pagination(doc);
    return { type: 'nextPage', page: pg.current + 1, hasNext: pg.hasNext };
  }

  const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'FIGURE', 'SECTION', 'ARTICLE']);

  function textOf(node) {
    let out = '';
    (function walk(n) {
      for (const c of Array.from(n.childNodes)) {
        if (c.nodeType === 3) out += c.nodeValue;
        else if (c.nodeType === 1) {
          const tag = c.tagName;
          if (tag === 'BR') out += '\n';
          else if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IMG' || tag === 'SVG') continue;
          else walk(c);
        }
      }
    })(node);
    return out.replace(/[\u200b-\u200d\ufeff]/g, '').split('\n').map(s => s.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  /** Convert the post `.prose` element to ordered blocks. `el` references the DOM node (if any). */
  function bodyBlocks(prose) {
    const blocks = [];
    const imageExtra = img => ({
      src: img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || '',
      width: img.naturalWidth || Number(img.getAttribute('width')) || 0,
      height: img.naturalHeight || Number(img.getAttribute('height')) || 0
    });
    const push = (type, text, el, extra) => blocks.push({ type, text, el, ...extra });
    (function walk(node) {
      for (const el of Array.from(node.children)) {
        const tag = el.tagName;
        if (tag === 'IMG') { push('image', clean(el.getAttribute('alt')), el, imageExtra(el)); continue; }
        if (tag === 'IFRAME' || tag === 'VIDEO') { push('embed', '', el, { src: el.getAttribute('src') || '' }); continue; }
        if (tag === 'PRE') { push('code', '', el); continue; }
        if (tag === 'BLOCKQUOTE') { const t = textOf(el); if (t) push('quote', t, el); continue; }
        if (tag === 'UL' || tag === 'OL' || tag === 'TABLE' || tag === 'FIGURE' || tag === 'DIV' || tag === 'SECTION') {
          if (el.querySelector('p, li, tr, blockquote, pre, img, iframe, h1, h2, h3, h4')) { walk(el); continue; }
        }
        const t = textOf(el);
        const imgs = Array.from(el.querySelectorAll('img'));
        const embeds = Array.from(el.querySelectorAll('iframe, video'));
        if (t) push('text', t, el);
        imgs.forEach(img => push('image', clean(img.getAttribute('alt')), img, imageExtra(img)));
        embeds.forEach(e => push('embed', '', e, { src: e.getAttribute('src') || '' }));
      }
    })(prose);
    return blocks;
  }

  function findCard(doc) {
    const h1 = doc.querySelector('h1[data-slot="card-title"]') || doc.querySelector('main h1');
    let card = h1;
    while (card && card.getAttribute && card.getAttribute('data-slot') !== 'card') card = card.parentElement;
    return { h1, card: card || h1?.parentElement || null };
  }

  function depthOf(li) {
    const m = String(li.getAttribute('style') || '').match(/margin-left:\s*([\d.]+)rem/);
    return m ? Math.round(parseFloat(m[1])) : 0;
  }

  function comments(doc) {
    const root = doc.querySelector('#comments');
    if (!root) return { declared: 0, items: [] };
    const heading = Array.from(root.querySelectorAll('h1,h2,h3,h4')).find(h => /^댓글/.test(clean(h.textContent)));
    const declared = Number((clean(heading?.textContent).match(/(\d+)/) || [])[1] || 0);
    const items = Array.from(root.querySelectorAll('li.comment-item')).map((li, i) => {
      const body = li.querySelector('.comment-body');
      const text = body ? textOf(body).replace(/\n+/g, ' ') : '';
      const hasImage = Boolean(body && body.querySelector('img'));
      const isPostAuthor = Array.from(li.querySelectorAll('span')).some(span =>
        clean(span.textContent) === '작성자' && !body?.contains(span) &&
        !span.closest('button') && span.closest('li.comment-item') === li);
      return { index: i, id: li.getAttribute('id') || '', author: firstAuthor(li), isPostAuthor, depth: depthOf(li), text, hasImage, el: li };
    }).filter(c => c.text || c.hasImage);
    return { declared, items };
  }

  /**
   * @param {{maxComments?:number, includeReplies?:boolean}} opts
   */
  function extractPost(doc, url, opts = {}) {
    const { maxComments = 30, includeReplies = true } = opts;
    const info = pageInfo(url, doc);
    const { h1, card } = findCard(doc);
    const header = card?.querySelector('[data-slot="card-header"]') || card;
    const prose = card?.querySelector('[data-slot="card-content"] .prose') || doc.querySelector('.prose');
    const dateEl = Array.from(header?.querySelectorAll('span') || []).find(s => /\d{4}년/.test(s.textContent));
    let list = [];
    let declared = 0;
    if (maxComments > 0) {
      const all = comments(doc);
      declared = all.declared;
      list = all.items.filter(c => includeReplies || c.depth === 0).slice(0, maxComments);
    } else declared = comments(doc).declared;
    return {
      url, id: info.postId, slug: info.slug,
      board: boardName(doc, info.slug),
      title: clean(h1?.textContent),
      author: firstAuthor(header),
      date: clean(dateEl?.textContent),
      blocks: prose ? bodyBlocks(prose) : [],
      commentsDeclared: declared,
      comments: list
    };
  }

  return { KNOWN_BOARDS, pageInfo, boardName, listPosts, pagination, findPageButton, nextTarget, extractPost, comments, bodyBlocks, textOf, clean };
});
