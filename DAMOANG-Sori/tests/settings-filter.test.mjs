import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  MAX_EXCLUDE_TITLE_KEYWORDS,
  sanitizeSettings,
  normalizeExcludeTitleKeywords,
  findExcludedTitleKeyword,
  saveSettings
} from '../lib/settings.js';
import { Broadcaster } from '../lib/broadcaster.js';

function setupBroadcaster(t, patch = {}, readHistory = []) {
  const stored = {
    sori_settings_v1: { ...DEFAULT_SETTINGS, postPauseSec: 0, readComments: false, ...patch },
    sori_read_history_v1: [...readHistory]
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ presets: [] }));
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => ({ [key]: structuredClone(stored[key]) }),
        set: async obj => { Object.assign(stored, structuredClone(obj)); },
        remove: async key => { delete stored[key]; }
      }
    },
    runtime: {
      onMessage: { addListener() {} },
      getURL: path => path,
      sendMessage: async () => ({ ok: true, tabId: 1 })
    },
    tabs: {
      sendMessage: async () => ({ ok: true })
    }
  };
  t.after(() => { delete globalThis.chrome; });
  const spoken = [];
  const notices = [];
  const tts = {
    unlockAll: async () => {},
    cancel() {},
    pause() {},
    resume() {},
    speak: async text => { spoken.push(text); }
  };
  const b = new Broadcaster({ tts, onState() {}, onNotice: msg => notices.push(msg) });
  b.state.status = 'playing';
  b.state.tabId = 1;
  return { b, spoken, notices, stored };
}

function makePost(id, title) {
  return {
    id: String(id),
    slug: 'free',
    board: '자유게시판',
    title,
    author: '작성자',
    blocks: [{ type: 'text', text: `${title} 본문입니다.` }],
    comments: []
  };
}

test('DEFAULT_SETTINGS includes theme and excludeTitleKeywords defaults', () => {
  assert.equal(DEFAULT_SETTINGS.theme, 'auto');
  assert.deepEqual(DEFAULT_SETTINGS.excludeTitleKeywords, []);
});

test('sanitizeSettings validates theme and normalizes excludeTitleKeywords', () => {
  assert.equal(sanitizeSettings({ theme: 'light' }).theme, 'light');
  assert.equal(sanitizeSettings({ theme: 'dark' }).theme, 'dark');
  assert.equal(sanitizeSettings({ theme: 'auto' }).theme, 'auto');
  assert.equal(sanitizeSettings({ theme: 'sepia' }).theme, 'auto');
  assert.equal(sanitizeSettings({ theme: '' }).theme, 'auto');
  assert.equal(sanitizeSettings({ theme: null }).theme, 'auto');

  const sanitized = sanitizeSettings({ excludeTitleKeywords: ' 광고, 스포\nSPOILER ,  광고 ' });
  assert.deepEqual(sanitized.excludeTitleKeywords, ['광고', '스포', 'SPOILER']);
  assert.deepEqual(DEFAULT_SETTINGS.excludeTitleKeywords, []);
});

test('normalizeExcludeTitleKeywords handles arrays, strings, whitespace, duplicates, and cap', () => {
  assert.deepEqual(normalizeExcludeTitleKeywords(null), []);
  assert.deepEqual(normalizeExcludeTitleKeywords(undefined), []);
  assert.deepEqual(normalizeExcludeTitleKeywords(123), []);
  assert.deepEqual(normalizeExcludeTitleKeywords({}), []);

  assert.deepEqual(
    normalizeExcludeTitleKeywords(['  Spoiler  ', 'spoiler', 'SPOILER', '', '   ', '광고', '광고', 42, null]),
    ['Spoiler', '광고']
  );

  assert.deepEqual(
    normalizeExcludeTitleKeywords('  정치 , 홍보\n스포\r\n홍보, ,  News , news '),
    ['정치', '홍보', '스포', 'News']
  );

  const many = Array.from({ length: MAX_EXCLUDE_TITLE_KEYWORDS + 35 }, (_, i) => `kw-${i}`);
  const capped = normalizeExcludeTitleKeywords(many);
  assert.equal(capped.length, MAX_EXCLUDE_TITLE_KEYWORDS);
  assert.equal(capped[0], 'kw-0');
  assert.equal(capped.at(-1), `kw-${MAX_EXCLUDE_TITLE_KEYWORDS - 1}`);
});

test('findExcludedTitleKeyword matches Korean, case-insensitive, whitespace, empty, and duplicates', () => {
  assert.equal(findExcludedTitleKeyword('오늘의 [스포] 영화 후기', ['광고', '스포']), '스포');
  assert.equal(findExcludedTitleKeyword('Breaking SPOILER Alert', ['  spoiler ', 'alert']), 'spoiler');
  assert.equal(findExcludedTitleKeyword('breaking spoiler alert', ['Spoiler', 'SPOILER']), 'Spoiler');
  assert.equal(findExcludedTitleKeyword('일반 자유게시판 글', ['광고', '스포']), null);
  assert.equal(findExcludedTitleKeyword('', ['광고']), null);
  assert.equal(findExcludedTitleKeyword(null, ['광고']), null);
  assert.equal(findExcludedTitleKeyword('광고 글', []), null);
  assert.equal(findExcludedTitleKeyword('광고 글', ['   ', '']), null);
  assert.equal(findExcludedTitleKeyword('광고 글', '스포, 광고'), '광고');
});

test('broadcaster skips excluded list items before navigating and respects skipRead', async t => {
  const { b, spoken, stored } = setupBroadcaster(
    t,
    { excludeTitleKeywords: ['광고', 'spoiler'], skipRead: true, sleepAfterPosts: 1 },
    ['102']
  );

  const list = [
    { id: '101', slug: 'free', url: 'https://damoang.net/free/101', title: '이미 읽은 글', read: true },
    { id: '102', slug: 'free', url: 'https://damoang.net/free/102', title: '히스토리 읽은 글', read: false },
    { id: '103', slug: 'free', url: 'https://damoang.net/free/103', title: '[광고] 특가 세일', read: false },
    { id: '104', slug: 'free', url: 'https://damoang.net/free/104', title: 'Movie SPOILER review', read: false },
    { id: '105', slug: 'free', url: 'https://damoang.net/free/105', title: '정상 게시물', read: false }
  ];

  let currentPostId = null;
  const navigatedIds = [];
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return {
        ok: true,
        pageInfo: currentPostId
          ? { type: 'post', slug: 'free', postId: currentPostId }
          : { type: 'list', slug: 'free', postId: '' }
      };
    }
    if (msg.type === 'SORI_EXTRACT_LIST') {
      return { ok: true, posts: list, pagination: { current: 1, hasNext: false } };
    }
    if (msg.type === 'SORI_NAVIGATE_POST') {
      navigatedIds.push(msg.id);
      currentPostId = msg.id;
      return { ok: true };
    }
    if (msg.type === 'SORI_EXTRACT_POST') {
      const row = list.find(p => p.id === currentPostId);
      return { ok: true, post: makePost(row.id, row.title), nextTarget: null };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.deepEqual(navigatedIds, ['105']);
  assert.equal(b.state.postsPlayed, 1);
  assert.ok(spoken.some(s => s.includes('정상 게시물')));
  assert.ok(spoken.every(s => !s.includes('광고') && !s.includes('SPOILER')));
  assert.ok(stored.sori_read_history_v1.includes('105'));
  assert.ok(!stored.sori_read_history_v1.includes('103'));
  assert.ok(!stored.sori_read_history_v1.includes('104'));
});

test('broadcaster safety net skips excluded fetched post without counting toward sleepAfterPosts', async t => {
  const { b, spoken, notices, stored } = setupBroadcaster(
    t,
    { excludeTitleKeywords: ['스포'], sleepAfterPosts: 1, skipRead: false }
  );

  const list = [
    { id: '201', slug: 'free', url: 'https://damoang.net/free/201', title: '[스포] 시작 게시물', read: false },
    { id: '202', slug: 'free', url: 'https://damoang.net/free/202', title: '[스포] 다음 제외 글', read: false },
    { id: '203', slug: 'free', url: 'https://damoang.net/free/203', title: '정상 게시물 1', read: false },
    { id: '204', slug: 'free', url: 'https://damoang.net/free/204', title: '정상 게시물 2', read: false }
  ];

  let currentPostId = '201';
  const navigatedIds = [];
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return { ok: true, pageInfo: { type: 'post', slug: 'free', postId: currentPostId } };
    }
    if (msg.type === 'SORI_EXTRACT_POST') {
      const idx = list.findIndex(p => p.id === currentPostId);
      const row = list[idx];
      const next = list[idx + 1] ? { type: 'post', post: list[idx + 1] } : null;
      return { ok: true, post: makePost(row.id, row.title), nextTarget: next };
    }
    if (msg.type === 'SORI_EXTRACT_LIST') {
      return { ok: true, posts: list, pagination: { current: 1, hasNext: false } };
    }
    if (msg.type === 'SORI_NAVIGATE_POST') {
      navigatedIds.push(msg.id);
      currentPostId = msg.id;
      return { ok: true };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.deepEqual(navigatedIds, ['203']);
  assert.equal(b.state.postsPlayed, 1);
  assert.ok(spoken.some(s => s.includes('정상 게시물 1')));
  assert.ok(spoken.every(s => !s.includes('스포')));
  assert.deepEqual(stored.sori_read_history_v1, ['203']);
  assert.ok(notices.some(n => n.includes('스포')));
  assert.ok(notices.some(n => n.includes('1개 게시물')));
});

test('broadcaster advances across fully excluded pages and stops cleanly at the last page', async t => {
  const { b, spoken, notices } = setupBroadcaster(
    t,
    { excludeTitleKeywords: ['광고'], autoNextPage: true }
  );

  const pages = {
    1: {
      posts: [
        { id: '301', slug: 'free', url: 'https://damoang.net/free/301', title: '[광고] 1페이지 A', read: false },
        { id: '302', slug: 'free', url: 'https://damoang.net/free/302', title: '[광고] 1페이지 B', read: false }
      ],
      pagination: { current: 1, hasNext: true }
    },
    2: {
      posts: [
        { id: '303', slug: 'free', url: 'https://damoang.net/free/303', title: '[광고] 2페이지 A', read: false }
      ],
      pagination: { current: 2, hasNext: true }
    },
    3: {
      posts: [
        { id: '304', slug: 'free', url: 'https://damoang.net/free/304', title: '[광고] 3페이지 A', read: false }
      ],
      pagination: { current: 3, hasNext: false }
    }
  };

  let currentPage = 1;
  const visitedPages = [];
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return { ok: true, pageInfo: { type: 'list', slug: 'free', postId: '', page: currentPage } };
    }
    if (msg.type === 'SORI_EXTRACT_LIST') {
      return { ok: true, ...pages[currentPage] };
    }
    if (msg.type === 'SORI_NAVIGATE_NEXT_PAGE') {
      visitedPages.push(msg.page);
      currentPage = msg.page;
      return { ok: true };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.deepEqual(visitedPages, [2, 3]);
  assert.equal(b.state.postsPlayed, 0);
  assert.deepEqual(spoken, []);
  assert.ok(notices.some(n => n.includes('더 이상 읽을 게시물이 없어')));
});

test('broadcaster stops cleanly when entire page is excluded and autoNextPage is false', async t => {
  const { b, spoken } = setupBroadcaster(
    t,
    { excludeTitleKeywords: ['광고'], autoNextPage: false }
  );

  let nextPageCalls = 0;
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return { ok: true, pageInfo: { type: 'list', slug: 'free', postId: '' } };
    }
    if (msg.type === 'SORI_EXTRACT_LIST') {
      return {
        ok: true,
        posts: [{ id: '401', slug: 'free', url: 'https://damoang.net/free/401', title: '[광고] 단독', read: false }],
        pagination: { current: 1, hasNext: true }
      };
    }
    if (msg.type === 'SORI_NAVIGATE_NEXT_PAGE') {
      nextPageCalls++;
      return { ok: true };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.equal(nextPageCalls, 0);
  assert.equal(b.state.postsPlayed, 0);
  assert.deepEqual(spoken, []);
});

test('broadcaster falls back to SORI_NEXT_TARGET filtering if SORI_EXTRACT_LIST has no posts', async t => {
  const { b, spoken } = setupBroadcaster(
    t,
    { excludeTitleKeywords: ['광고'], sleepAfterPosts: 1 }
  );

  const list = [
    { id: '501', slug: 'free', url: 'https://damoang.net/free/501', title: '[광고] 건너뛸 글' },
    { id: '502', slug: 'free', url: 'https://damoang.net/free/502', title: '읽을 글' }
  ];

  let currentPostId = null;
  const navigatedIds = [];
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return {
        ok: true,
        pageInfo: currentPostId
          ? { type: 'post', slug: 'free', postId: currentPostId }
          : { type: 'list', slug: 'free', postId: '' }
      };
    }
    if (msg.type === 'SORI_EXTRACT_LIST') {
      return { ok: true }; // simulate fallback
    }
    if (msg.type === 'SORI_NEXT_TARGET') {
      const seen = new Set((msg.visited || []).map(String));
      const hit = list.find(p => !seen.has(p.id));
      return { ok: true, nextTarget: hit ? { type: 'post', post: hit } : null };
    }
    if (msg.type === 'SORI_NAVIGATE_POST') {
      navigatedIds.push(msg.id);
      currentPostId = msg.id;
      return { ok: true };
    }
    if (msg.type === 'SORI_EXTRACT_POST') {
      const row = list.find(p => p.id === currentPostId);
      return { ok: true, post: makePost(row.id, row.title), nextTarget: null };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.deepEqual(navigatedIds, ['502']);
  assert.equal(b.state.postsPlayed, 1);
  assert.ok(spoken.some(s => s.includes('읽을 글')));
});

test('changing broadcast style mid-broadcast applies to the next post without stopping', async t => {
  const { b, spoken } = setupBroadcaster(t, {
    presetId: 'verbatim',
    llmEnabled: true,
    llmModel: 'test-model',
    sleepAfterPosts: 2
  });
  b._presets = [
    { id: 'verbatim', name: '있는 그대로 읽기', useLLM: false, prompt: '' },
    { id: 'radio-dj', name: '친근한 라디오 DJ', useLLM: true, prompt: 'DJ 스타일로 진행해 주세요.' }
  ];

  const llmRequests = [];
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    llmRequests.push(JSON.parse(opts.body));
    return Response.json({
      choices: [{ message: { content: '[본문] DJ 스타일로 재구성된 두 번째 글입니다.' } }]
    });
  });

  const list = [
    { id: '601', slug: 'free', url: 'https://damoang.net/free/601', title: '첫 번째 글', read: false },
    { id: '602', slug: 'free', url: 'https://damoang.net/free/602', title: '두 번째 글', read: false }
  ];

  let currentPostId = '601';
  let styleChanged = false;
  const origSpeak = b.tts.speak;
  b.tts.speak = async text => {
    await origSpeak(text);
    if (!styleChanged) {
      styleChanged = true;
      await saveSettings({ presetId: 'radio-dj' });
    }
  };

  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return { ok: true, pageInfo: { type: 'post', slug: 'free', postId: currentPostId } };
    }
    if (msg.type === 'SORI_EXTRACT_POST') {
      const idx = list.findIndex(p => p.id === currentPostId);
      const row = list[idx];
      const next = list[idx + 1] ? { type: 'post', post: list[idx + 1] } : null;
      return { ok: true, post: makePost(row.id, row.title), nextTarget: next };
    }
    if (msg.type === 'SORI_NAVIGATE_POST') {
      currentPostId = msg.id;
      return { ok: true };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.equal(b.state.postsPlayed, 2);
  assert.equal(llmRequests.length, 1);
  assert.match(llmRequests[0].messages[0].content, /DJ 스타일로 진행해 주세요/);
  assert.ok(spoken.some(s => s.includes('첫 번째 글 본문입니다.')));
  assert.ok(spoken.some(s => s.includes('DJ 스타일로 재구성된 두 번째 글입니다.')));
});

test('broadcaster refreshes nextTarget after playback if initial extract missed the hydrated list', async t => {
  const { b, spoken } = setupBroadcaster(t, { sleepAfterPosts: 2 });

  const list = [
    { id: '701', slug: 'free', url: 'https://damoang.net/free/701', title: '첫 글', read: false },
    { id: '702', slug: 'free', url: 'https://damoang.net/free/702', title: '둘째 글', read: false }
  ];

  let currentPostId = '701';
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') {
      return { ok: true, pageInfo: { type: 'post', slug: 'free', postId: currentPostId } };
    }
    if (msg.type === 'SORI_EXTRACT_POST') {
      const row = list.find(p => p.id === currentPostId);
      // Simulate bottom board list not hydrated yet during initial post extraction
      return { ok: true, post: makePost(row.id, row.title), nextTarget: { type: 'nextPage', page: 2, hasNext: false } };
    }
    if (msg.type === 'SORI_NEXT_TARGET') {
      const idx = list.findIndex(p => p.id === msg.currentId);
      const next = idx >= 0 && list[idx + 1] ? { type: 'post', post: list[idx + 1] } : null;
      return { ok: true, nextTarget: next };
    }
    if (msg.type === 'SORI_NAVIGATE_POST') {
      currentPostId = msg.id;
      return { ok: true };
    }
    return { ok: true };
  };

  await b._loop(1, new AbortController().signal);
  assert.equal(b.state.postsPlayed, 2);
  assert.ok(spoken.some(s => s.includes('둘째 글 본문입니다.')));
});

test('full reload navigation matches URLs with query parameters or trailing slashes', async t => {
  const { b } = setupBroadcaster(t);
  chrome.tabs.get = async () => ({ url: 'https://www.damoang.net/free/123/?page=2', status: 'complete' });
  chrome.tabs.sendMessage = async (_id, msg) => msg.type === 'SORI_NAVIGATE_POST'
    ? { ok: true, fullReload: true, url: 'https://damoang.net/free/123' }
    : { ok: true };
  const moved = await b._navigateTarget(
    1,
    { type: 'post', post: { url: 'https://damoang.net/free/123', id: '123' } },
    DEFAULT_SETTINGS,
    'free',
    new AbortController().signal
  );
  assert.equal(moved, true);
});
