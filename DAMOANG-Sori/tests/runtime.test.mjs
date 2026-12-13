import test from 'node:test';
import assert from 'node:assert/strict';
import { saveSettings, loadSettings, DEFAULT_SETTINGS } from '../lib/settings.js';
import { ChromeTTSEngine } from '../lib/tts/engine-chrome-tts.js';
import { PhononTTSEngine } from '../lib/tts/engine-phonon.js';
import { getEventListeners } from 'node:events';
import { Broadcaster } from '../lib/broadcaster.js';

function setup(t, patch = {}) {
  const stored = { sori_settings_v1: { ...DEFAULT_SETTINGS, postPauseSec: 0, ...patch } };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ presets: [] }));
  globalThis.chrome = {
    storage: { local: {
      get: async key => ({ [key]: structuredClone(stored[key]) }),
      set: async obj => { Object.assign(stored, structuredClone(obj)); },
      remove: async key => { delete stored[key]; }
    } },
    runtime: { onMessage: { addListener() {} }, getURL: path => path,
      sendMessage: async () => ({ ok: true, tabId: 1 }) },
    tabs: { sendMessage: async () => ({ ok: true }) }
  };
  t.after(() => { delete globalThis.chrome; });
  const spoken = [];
  const notices = [];
  const tts = { unlockAll: async () => {}, cancel() {}, pause() {}, resume() {},
    speak: async text => { spoken.push(text); } };
  const b = new Broadcaster({ tts, onState() {}, onNotice: msg => notices.push(msg) });
  b.state.status = 'playing';
  b.state.tabId = 1;
  return { b, tts, spoken, notices, stored };
}
const post = {
  id: '123', slug: 'free', board: '자유게시판', title: '테스트 제목', author: '작성자',
  blocks: [{ type: 'text', text: '본문 문장입니다.' }],
  comments: [{ author: '댓글 작성자', text: '댓글 문장입니다.', depth: 0 }]
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('concurrent settings patches preserve both changed fields', async t => {
  setup(t);
  await Promise.all([saveSettings({ rate: 1.5 }), saveSettings({ maxComments: 7 })]);
  const s = await loadSettings();
  assert.equal(s.rate, 1.5);
  assert.equal(s.maxComments, 7);
});

test('TTS abort while voices load never starts speaking', async t => {
  setup(t);
  let completeVoices;
  let calls = 0;
  chrome.tts = { getVoices: cb => { completeVoices = cb; }, speak: () => { calls++; } };
  const abort = new AbortController();
  const pending = new ChromeTTSEngine('os').speak('취소될 문장', { signal: abort.signal });
  abort.abort();
  completeVoices([{ voiceName: '한국어', lang: 'ko-KR' }]);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('stop during startup prevents a late tab connection from starting playback', async t => {
  const { b } = setup(t);
  const gate = Promise.withResolvers();
  chrome.runtime.sendMessage = () => gate.promise;
  let loops = 0;
  b._loop = async () => { loops++; };
  const running = b.start();
  await tick();
  b.stop();
  gate.resolve({ ok: true, tabId: 1 });
  await running;
  assert.equal(loops, 0);
  assert.equal(b.state.status, 'idle');
});

test('full reload readiness works even if PAGE_READY arrived before navigation replied', async t => {
  const { b } = setup(t);
  chrome.tabs.get = async () => ({ url: 'https://damoang.net/free/123', status: 'complete' });
  chrome.tabs.sendMessage = async (_id, msg) => msg.type === 'SORI_NAVIGATE_POST'
    ? { ok: true, fullReload: true, url: 'https://damoang.net/free/123' } : { ok: true };
  assert.equal(await b._navigateTarget(1, { type: 'post', post: { url: 'https://damoang.net/free/123', id: '123' } }, DEFAULT_SETTINGS, 'free', new AbortController().signal), true);
});

test('skipping a post while waiting for LLM output aborts the producer and wakes playback', async t => {
  const { b } = setup(t);
  b._presets = [{ id: 'summary', useLLM: true, prompt: '요약' }];
  let llmSignal;
  t.mock.method(globalThis, 'fetch', (_url, opts) => {
    llmSignal = opts.signal;
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  });
  const settings = { ...DEFAULT_SETTINGS, llmEnabled: true, llmModel: 'test', presetId: 'summary' };
  const running = b._playPost(1, post, 1, settings, new AbortController().signal);
  // The intro pause expires, leaving the consumer waiting on an empty queue.
  await new Promise(resolve => setTimeout(resolve, 480));
  b.skipPost();
  await running;
  assert.equal(llmSignal.aborted, true);
  assert.equal(b._wakeQueue, null);
});

test('comment skipping preserves body playback and filters subsequent comments', async t => {
  const { b, tts, spoken } = setup(t);
  const abort = new AbortController();
  tts.speak = async text => {
    spoken.push(text);
    if (spoken.length === 1) b.skipComments();
  };
  await b._playPost(1, post, 1, DEFAULT_SETTINGS, abort.signal);
  assert.ok(spoken.includes('본문 문장입니다.'));
  assert.ok(spoken.every(text => !text.includes('댓글 문장입니다.')));
});

test('template playback records history and obeys the post sleep timer', async t => {
  const { b, notices, stored } = setup(t, { sleepAfterPosts: 1, readComments: false });
  chrome.tabs.sendMessage = async (_id, msg) => {
    if (msg.type === 'SORI_PING') return { ok: true, pageInfo: { type: 'post', slug: 'free' } };
    if (msg.type === 'SORI_EXTRACT_POST') return { ok: true, post, nextTarget: null };
    return { ok: true };
  };
  await b._loop(1, new AbortController().signal);
  assert.deepEqual(stored.sori_read_history_v1, ['123']);
  assert.equal(b.state.postsPlayed, 1);
  assert.ok(notices.some(msg => msg.includes('1개 게시물')));
});


test('Phonon cancellation during model loading prevents delayed audio playback', async () => {
  const engine = new PhononTTSEngine();
  const gate = Promise.withResolvers();
  engine.unlock = async () => {};
  engine.prepare = () => gate.promise;
  let streams = 0;
  engine.instance = { stream() { streams++; } };
  const pending = engine.speak('취소할 음성');
  await tick();
  engine.cancel();
  gate.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(streams, 0);
});

test('pause gate resumes and removes its abort listener', async t => {
  const { b } = setup(t);
  const abort = new AbortController();
  b.pause();
  const pending = b._waitIfPaused(abort.signal);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 1);
  b.resume();
  await pending;
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
});

test('empty LLM output falls back to the body without repeating the intro', async t => {
  const { b, spoken, notices } = setup(t);
  b._presets = [{ id: 'summary', useLLM: true, prompt: '요약' }];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: '' } }] }));
  await b._playPost(1, post, 1, {
    ...DEFAULT_SETTINGS, llmEnabled: true, llmModel: 'test', presetId: 'summary', readComments: false
  }, new AbortController().signal);
  assert.ok(spoken.includes('본문 문장입니다.'));
  assert.equal(spoken.filter(text => text.includes('테스트 제목')).length, 1);
  assert.ok(notices.some(msg => msg.includes('원문으로 대체')));
});

test('Nano provider generates a broadcast without an OpenAI endpoint or model', async t => {
  const { b, spoken } = setup(t);
  b._presets = [{ id: 'summary', useLLM: true, prompt: '요약' }];
  const oldAPI = globalThis.LanguageModel;
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async () => ({ async *promptStreaming() { yield '[본문] 내장 모델의 대본입니다.'; }, destroy() {} })
  };
  t.after(() => {
    if (oldAPI === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = oldAPI;
  });
  await b._playPost(1, post, 1, {
    ...DEFAULT_SETTINGS, llmEnabled: true, llmProvider: 'nano', llmEndpoint: '', llmModel: '', presetId: 'summary'
  }, new AbortController().signal);
  assert.ok(spoken.includes('내장 모델의 대본입니다.'));
});

test('skip post cancels image processing without leaking its jump or loading status', async t => {
  const { b, spoken } = setup(t);
  let imageSignal;
  t.mock.method(globalThis, 'fetch', (_url, options) => {
    imageSignal = options.signal;
    return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  });
  const running = b._playPost(1, {
    ...post, blocks: [{ type: 'image', src: 'https://cdn.damoang.net/picture.png', width: 640, height: 480 }]
  }, 1, { ...DEFAULT_SETTINGS, vlmEnabled: true, llmModel: 'vision' }, new AbortController().signal);
  await tick();
  assert.ok(imageSignal);
  b.skipPost();
  await running;
  assert.equal(imageSignal.aborted, true);
  assert.equal(b._jumpRequest, null);
  assert.equal(b.state.llmStreaming, false);
  assert.deepEqual(spoken, []);
});
