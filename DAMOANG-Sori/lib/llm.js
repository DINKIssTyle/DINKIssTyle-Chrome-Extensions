/*
 * OpenAI-compatible LLM client.
 * Accepts "host:port" or full URLs and auto-completes `/v1`, `/models`, `/chat/completions`.
 */

const LOCAL_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\]|[^.]+|.*\.local)$/i;

/**
 * Normalize user input ("localhost:1234", "192.168.0.5:8000", "api.openai.com",
 * "https://host/v1/chat/completions") into a clean base URL ending in `/v1` (or custom path).
 */
export function normalizeEndpoint(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  let withScheme = raw;
  if (!/^https?:\/\//i.test(raw)) {
    const hostOnly = raw.split('/')[0].replace(/:\d+$/, '');
    const scheme = LOCAL_HOST_RE.test(hostOnly) || /:\d+(\/|$)/.test(raw) ? 'http://' : 'https://';
    withScheme = scheme + raw;
  }
  try {
    const url = new URL(withScheme);
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/chat\/completions$/i, '');
    } else if (/\/models$/i.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/models$/i, '');
    }
    if (!url.pathname || url.pathname === '/') {
      url.pathname = '/v1';
    }
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function endpointOriginPattern(endpoint) {
  const normalized = normalizeEndpoint(endpoint);
  if (!normalized) return '';
  try {
    const u = new URL(normalized);
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return '';
  }
}

function authHeaders(apiKey) {
  const key = String(apiKey || '').trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function createHttpError(response) {
  let detail = '';
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text);
      detail = json?.error?.message || json?.message || text;
    } catch {
      detail = text;
    }
  } catch { /* ignore */ }
  const msg = detail ? detail.slice(0, 200) : response.statusText;
  return new Error(`LLM HTTP ${response.status}: ${msg}`);
}

export async function listModels({ endpoint, apiKey = '', signal } = {}) {
  const base = normalizeEndpoint(endpoint);
  if (!base) throw new Error('API 주소를 입력해 주세요.');
  const res = await fetch(`${base}/models`, {
    headers: authHeaders(apiKey),
    signal
  });
  if (!res.ok) throw await createHttpError(res);
  const data = await res.json();
  const list = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.models)
      ? data.models
      : [];
  return list.map(m => (typeof m === 'string' ? m : m?.id || m?.name || '')).filter(Boolean);
}

export async function testConnection(settings) {
  const models = await listModels(settings);
  return {
    endpoint: normalizeEndpoint(settings.endpoint),
    models,
    message: models.length ? `연결 성공 · 모델 ${models.length}개` : '연결 성공 (모델 목록 비어 있음)'
  };
}

/**
 * Parse an SSE byte stream (OpenAI chat.completion.chunk format) and invoke `onDelta(text)`.
 */
export async function parseSSEStream(reader, onDelta) {
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  const processLine = line => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') return true;
    if (!payload) return;
    let json;
    try { json = JSON.parse(payload); } catch { return; }
    if (json?.error) throw new Error(json.error.message || 'LLM 스트리밍 오류');
    const delta = json?.choices?.[0]?.delta?.content
      ?? json?.choices?.[0]?.message?.content
      ?? json?.choices?.[0]?.text
      ?? '';
    if (typeof delta === 'string' && delta) {
      full += delta;
      onDelta(delta);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (processLine(line)) {
          await reader.cancel?.();
          return full;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer) {
      for (const line of buffer.split('\n')) {
        if (processLine(line)) break;
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  return full;
}

function extractNonStreamContent(data) {
  const content = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => p?.text || p?.content || '').join('');
  return '';
}

/**
 * Stream a chat completion from an OpenAI-compatible server.
 * Falls back cleanly if the server returns a non-streaming JSON body.
 */
export async function streamChat(settings, messages, { signal, onDelta = () => {} } = {}) {
  const base = normalizeEndpoint(settings.endpoint);
  if (!base) throw new Error('LLM 엔드포인트가 설정되지 않았습니다.');
  if (!settings.model) throw new Error('LLM 모델이 선택되지 않았습니다.');

  const body = {
    model: settings.model,
    messages,
    stream: true
  };
  if (Number.isFinite(Number(settings.temperature)) && !settings.temperatureAuto) {
    body.temperature = Number(settings.temperature);
  }

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(settings.apiKey)
    },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) throw await createHttpError(res);

  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
  if (res.body?.getReader && ct.includes('text/event-stream')) {
    const content = await parseSSEStream(res.body.getReader(), onDelta);
    if (!content.trim()) throw new Error('LLM이 빈 대본을 반환했습니다.');
    return content;
  }
  const data = await res.json();
  const content = extractNonStreamContent(data);
  if (!content.trim()) throw new Error('LLM이 빈 대본을 반환했습니다.');
  onDelta(content);
  return content;
}
