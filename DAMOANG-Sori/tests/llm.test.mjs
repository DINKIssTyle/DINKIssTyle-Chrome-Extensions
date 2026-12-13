import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEndpoint, endpointOriginPattern, parseSSEStream } from '../lib/llm.js';

test('normalizeEndpoint auto-completes host:port and paths', () => {
  assert.equal(normalizeEndpoint('localhost:1234'), 'http://localhost:1234/v1');
  assert.equal(normalizeEndpoint('192.168.0.10:8080'), 'http://192.168.0.10:8080/v1');
  assert.equal(normalizeEndpoint('api.openai.com'), 'https://api.openai.com/v1');
  assert.equal(normalizeEndpoint('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1');
  assert.equal(normalizeEndpoint('http://127.0.0.1:11434/v1/models'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeEndpoint('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(normalizeEndpoint(''), '');
});

test('endpointOriginPattern extracts permission pattern', () => {
  assert.equal(endpointOriginPattern('192.168.0.10:1234'), 'http://192.168.0.10:1234/*');
  assert.equal(endpointOriginPattern('api.openai.com'), 'https://api.openai.com/*');
});

test('parseSSEStream decodes chunked OpenAI SSE responses', async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"안녕"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"하세요."}}]}\n',
    'data: [DONE]\n'
  ];
  const encoder = new TextEncoder();
  let i = 0;
  const fakeReader = {
    async read() {
      if (i >= chunks.length) return { done: true, value: undefined };
      return { done: false, value: encoder.encode(chunks[i++]) };
    }
  };
  const deltas = [];
  const full = await parseSSEStream(fakeReader, d => deltas.push(d));
  assert.equal(full, '안녕하세요.');
  assert.deepEqual(deltas, ['안녕', '하세요.']);
});

test('SSE stops at DONE even when the server keeps the connection open', async () => {
  let reads = 0;
  let cancelled = false;
  const result = await parseSSEStream({
    async read() {
      reads++;
      if (reads > 1) throw new Error('read past DONE');
      return { done: false, value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"완료"}}]}\n\ndata: [DONE]\n\n') };
    },
    async cancel() { cancelled = true; }
  }, () => {});
  assert.equal(result, '완료');
  assert.equal(cancelled, true);
});

test('SSE surfaces error frames so playback can fall back to the original', async () => {
  await assert.rejects(parseSSEStream({
    async read() {
      return { done: false, value: new TextEncoder().encode('data: {"error":{"message":"model unavailable"}}\n\n') };
    }
  }, () => {}), /model unavailable/);
});
