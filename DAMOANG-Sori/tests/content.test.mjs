import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';

const domScript = readFileSync(new URL('../content/damoang-dom.js', import.meta.url), 'utf8');
const contentScript = readFileSync(new URL('../content/content.js', import.meta.url), 'utf8');

function setup(t, html) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { window, document } = parseHTML(html);
  let listener;
  const context = vm.createContext({
    window: {}, document, location: { href: 'https://damoang.net/free/123' }, URL,
    MutationObserver: window.MutationObserver,
    setTimeout, clearTimeout, setInterval, clearInterval,
    chrome: { runtime: {
      sendMessage: async () => {},
      onMessage: { addListener: fn => { listener = fn; } }
    } }
  });
  vm.runInContext(domScript, context);
  context.window.DamoangDOM = context.DamoangDOM;
  vm.runInContext(contentScript, context);
  return options => new Promise(resolve => listener({ type: 'SORI_WAIT_READY', options }, {}, resolve));
}

const postHtml = '<html><body><main><h1 data-slot="card-title">제목</h1><div class="prose">본문</div></main></body></html>';

test('page readiness settles after 300ms despite the 250ms polling interval', async t => {
  const wait = setup(t, postHtml);
  const result = wait({ expectedType: 'post' });
  t.mock.timers.tick(300);
  assert.equal((await result).ok, true);
});

test('page readiness has an independent deadline when the target never appears', async t => {
  const wait = setup(t, '<html><body><main></main></body></html>');
  const result = wait({ expectedType: 'post', timeoutMs: 1000 });
  t.mock.timers.tick(1000);
  assert.equal((await result).timeout, true);
});

test('page readiness rejects a different post ID', async t => {
  const wait = setup(t, postHtml);
  const result = wait({ expectedType: 'post', expectedId: '999', timeoutMs: 1000 });
  t.mock.timers.tick(1000);
  assert.equal((await result).timeout, true);
});

test('Cloudflare challenge pauses readiness immediately', async t => {
  const wait = setup(t, '<html><body><form id="challenge-form"></form></body></html>');
  assert.equal((await wait()).challenge, true);
});
