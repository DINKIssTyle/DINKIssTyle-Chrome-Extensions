import test from 'node:test';
import assert from 'node:assert/strict';
import { nanoAvailability, prepareNano, streamAI } from '../lib/ai-provider.js';
import { describePostImages, loadVisionImage } from '../lib/vision.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../lib/settings.js';
import { buildTemplateScript } from '../lib/script-builder.js';

const settings = { ...DEFAULT_SETTINGS, llmModel: 'vision-model', vlmEnabled: true };
const block = { type: 'image', src: 'https://cdn.damoang.net/picture.png', width: 640, height: 480, text: '' };
function mockBitmap(t, width = 640, height = 480) {
  const previous = globalThis.createImageBitmap;
  let closed = 0;
  globalThis.createImageBitmap = async () => ({ width, height, close() { closed++; } });
  t.after(() => {
    if (previous === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = previous;
  });
  return () => closed;
}
function mockNano(t, api) {
  const previous = globalThis.LanguageModel;
  globalThis.LanguageModel = api;
  t.after(() => {
    if (previous === undefined) delete globalThis.LanguageModel;
    else globalThis.LanguageModel = previous;
  });
}

test('vision settings default off and sanitize limits and provider', () => {
  assert.equal(DEFAULT_SETTINGS.vlmEnabled, false);
  const sanitized = sanitizeSettings({ vlmMaxKB: -1, vlmMaxEdge: 999999, vlmMaxImages: 20, llmProvider: 'bad' });
  assert.equal(sanitized.vlmMaxKB, 64);
  assert.equal(sanitized.vlmMaxEdge, 8192);
  assert.equal(sanitized.vlmMaxImages, 10);
  assert.equal(sanitized.llmProvider, 'openai');
});

test('vision disabled or oversized DOM dimensions never download images', async t => {
  t.mock.method(globalThis, 'fetch', async () => { assert.fail('image should be skipped before fetching'); });
  const post = { blocks: [block] };
  assert.equal(await describePostImages(post, { ...settings, vlmEnabled: false }), post);
  const large = { blocks: [{ ...block, height: 10000 }] };
  const result = await describePostImages(large, settings);
  assert.equal(result.blocks[0].type, 'image');
});

test('vision rejects unsupported hosts and excessive Content-Length before reading the body', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(new Uint8Array(1), { headers: { 'content-type': 'image/png', 'content-length': String(3 * 1024 * 1024) } });
  });
  await assert.rejects(loadVisionImage({ ...block, src: 'https://external.example/image.png' }, settings), /외부 이미지/);
  assert.equal(requests, 0);
  await assert.rejects(loadVisionImage(block, settings), /용량 제한/);
  assert.equal(requests, 1);
});

test('vision cancels a growing body that exceeds the limit without a Content-Length', async t => {
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(65 * 1024)); },
    cancel() { cancelled = true; }
  }), { headers: { 'content-type': 'image/png' } }));
  await assert.rejects(loadVisionImage(block, { ...settings, vlmMaxKB: 64 }), /용량 제한/);
  assert.equal(cancelled, true);
});

test('vision checks actual decoded dimensions and closes the bitmap', async t => {
  const closed = mockBitmap(t, 4096, 4096);
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }));
  await assert.rejects(loadVisionImage(block, settings), /픽셀 크기/);
  assert.equal(closed(), 1);
});

test('vision sends bounded inline data to OpenAI, preserves block positions and honors the image count', async t => {
  mockBitmap(t);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://cdn.damoang.net/')) return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } });
    requests.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: '책상 위에 컴퓨터가 있습니다.' } }] });
  });
  const post = { title: '사진', blocks: [{ type: 'text', text: '본문' }, block, { ...block }] };
  const result = await describePostImages(post, { ...settings, vlmMaxImages: 1 });
  assert.equal(result.blocks.length, 3);
  assert.equal(result.blocks[0].text, '본문');
  assert.equal(result.blocks[1].type, 'text');
  assert.match(result.blocks[1].text, /이미지 설명입니다/);
  assert.equal(result.blocks[2].type, 'image');
  assert.equal(post.blocks[1].type, 'image');
  assert.equal(requests.length, 1);
  const parts = requests[0].messages.at(-1).content;
  assert.equal(parts[1].image_url.url, 'data:image/png;base64,AQID');
  assert.ok(buildTemplateScript(result).segments.some(s => s.idx === 1 && s.text.includes('컴퓨터')));
});

test('non-vision model failures leave the image announcement and continue text playback', async t => {
  mockBitmap(t);
  t.mock.method(globalThis, 'fetch', async url => String(url).startsWith('https://cdn.damoang.net/')
    ? new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })
    : new Response('model does not support images', { status: 400 }));
  const result = await describePostImages({ blocks: [block, { type: 'text', text: '남은 본문' }] }, settings);
  assert.equal(result.blocks[0].type, 'image');
  assert.equal(result.blocks[1].text, '남은 본문');
});

test('aborting image generation propagates instead of silently treating it as an image skip', async t => {
  const abort = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => {
    abort.abort();
    throw new DOMException('Aborted', 'AbortError');
  });
  await assert.rejects(describePostImages({ blocks: [block] }, settings, { signal: abort.signal }), { name: 'AbortError' });
});

test('Nano detects an absent API and Korean unsupported devices', async t => {
  mockNano(t, undefined);
  assert.equal((await nanoAvailability()).status, 'unavailable');
  globalThis.LanguageModel = { create() {}, availability: async options => {
    assert.deepEqual(options.expectedOutputs[0].languages, ['ko']);
    return 'unavailable';
  } };
  await assert.rejects(streamAI({ ...settings, llmProvider: 'nano' }, []), /한국어/);
});

test('Nano preparation calls create directly with Korean/image capabilities and destroys its session', async t => {
  let created = false;
  let destroyed = false;
  mockNano(t, {
    create: options => {
      created = true;
      assert.ok(options.expectedInputs.some(i => i.type === 'image'));
      assert.deepEqual(options.expectedOutputs[0].languages, ['ko']);
      return Promise.resolve({ destroy() { destroyed = true; } });
    }
  });
  const pending = prepareNano({ images: true });
  assert.equal(created, true);
  await pending;
  assert.equal(destroyed, true);
});

test('Nano streams locally with system prompts, Blob images and cleanup without HTTP', async t => {
  let destroyed = 0;
  let createOptions;
  let prompt;
  const image = { blob: new Blob(['image']), dataUrl: 'unused' };
  t.mock.method(globalThis, 'fetch', async () => { assert.fail('Nano must not use HTTP'); });
  mockNano(t, {
    availability: async () => 'available',
    create: async options => {
      createOptions = options;
      return {
        async *promptStreaming(messages) { prompt = messages; yield '첫 문장. '; yield '둘째 문장.'; },
        destroy() { destroyed++; }
      };
    }
  });
  const deltas = [];
  const result = await streamAI({ ...settings, llmProvider: 'nano' }, [
    { role: 'system', content: '시스템 규칙' }, { role: 'user', content: '질문' }
  ], { image, onDelta: delta => deltas.push(delta) });
  assert.equal(result, '첫 문장. 둘째 문장.');
  assert.equal(deltas.length, 2);
  assert.equal(createOptions.initialPrompts[0].content, '시스템 규칙');
  assert.equal(prompt[0].content[1].value, image.blob);
  assert.equal(destroyed, 1);
});

test('Nano refuses to auto-download while broadcasting and cleans up after streaming errors', async t => {
  let created = 0;
  let destroyed = 0;
  mockNano(t, {
    availability: async () => 'downloadable',
    create: async () => {
      created++;
      return { async *promptStreaming() { throw new Error('context full'); }, destroy() { destroyed++; } };
    }
  });
  const config = { ...settings, llmProvider: 'nano' };
  await assert.rejects(streamAI(config, []), /먼저 완료/);
  assert.equal(created, 0);
  LanguageModel.availability = async () => 'available';
  await assert.rejects(streamAI(config, [{ role: 'user', content: '질문' }]), /context full/);
  assert.equal(destroyed, 1);
});
