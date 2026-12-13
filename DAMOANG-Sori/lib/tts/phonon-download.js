/*
 * Direct Hugging Face downloader for Phonon Korean model + voices.
 * Stores fetched files into Cache Storage (`phonon-tts-v1`) keyed by the HF resolve URL
 * so vendor `phonon-tts` reads them offline without needing the token again.
 */
import {
  PHONON_CACHE_NAME,
  PHONON_KO,
  phononAllUrls,
  phononRequiredUrls
} from './phonon-models.js';

// Memory-only token (never persisted unless user explicitly opts in via settings)
let memoryToken = '';
export function setMemoryHfToken(token) {
  memoryToken = String(token || '').trim();
}
export function getMemoryHfToken() {
  return memoryToken;
}

export class PhononAuthError extends Error {
  constructor(status) {
    super(
      status === 401
        ? 'Hugging Face 토큰이 유효하지 않거나 누락되었습니다.'
        : '모델 접근 권한이 없습니다. Hugging Face에서 phonon-40m-ko와 phonon-voices 약관에 동의했는지 확인해 주세요.'
    );
    this.name = 'PhononAuthError';
    this.status = status;
  }
}

async function openPhononCache() {
  if (typeof caches === 'undefined') throw new Error('이 환경에서는 Cache Storage를 사용할 수 없습니다.');
  return caches.open(PHONON_CACHE_NAME);
}

/** Check which model files are already cached and estimate total cached bytes. */
export async function getPhononCacheStatus(voice = 'default') {
  const cache = await openPhononCache();
  const required = phononRequiredUrls(voice);
  const all = phononAllUrls();
  let missingRequired = 0;
  let cachedCount = 0;
  let totalBytes = 0;

  for (const url of all) {
    const match = await cache.match(url);
    if (match) {
      cachedCount++;
      const len = Number(match.headers.get('content-length') || 0);
      if (len > 0) {
        totalBytes += len;
      } else {
        try {
          const buf = await match.clone().arrayBuffer();
          totalBytes += buf.byteLength;
        } catch { /* ignore */ }
      }
    } else if (required.includes(url)) {
      missingRequired++;
    }
  }
  return {
    ready: missingRequired === 0,
    missingRequired,
    cachedCount,
    totalFiles: all.length,
    totalBytes
  };
}

/**
 * Download missing Phonon files from Hugging Face into `phonon-tts-v1` Cache Storage.
 * @param {{token?:string, voice?:string, includeAllVoices?:boolean, signal?:AbortSignal, onProgress?:(info:{file:string, fileIndex:number, totalFiles:number, loaded:number, total:number|null, fraction:number})=>void}} opts
 */
export async function downloadPhononModels(opts = {}) {
  const {
    token = memoryToken,
    voice = 'default',
    includeAllVoices = true,
    signal,
    onProgress = () => {}
  } = opts;
  const cleanToken = String(token || '').trim();
  const cache = await openPhononCache();

  // Request persistent storage so Chrome doesn't evict the ~150MB checkpoint
  try { await navigator.storage?.persist?.(); } catch { /* best effort */ }

  const urls = includeAllVoices ? phononAllUrls() : phononRequiredUrls(voice);
  const missing = [];
  for (const url of urls) {
    const hit = await cache.match(url);
    if (!hit) missing.push(url);
  }
  if (!missing.length) {
    onProgress({ file: '', fileIndex: urls.length, totalFiles: urls.length, loaded: 1, total: 1, fraction: 1 });
    return getPhononCacheStatus(voice);
  }

  for (let i = 0; i < missing.length; i++) {
    if (signal?.aborted) throw new DOMException('다운로드가 취소되었습니다.', 'AbortError');
    const url = missing[i];
    const file = url.split('/').pop() || url;
    onProgress({ file, fileIndex: i, totalFiles: missing.length, loaded: 0, total: null, fraction: i / missing.length });

    const headers = cleanToken ? { Authorization: `Bearer ${cleanToken}` } : {};
    const res = await fetch(url, { headers, signal, cache: 'no-store' });
    if (res.status === 401 || res.status === 403) throw new PhononAuthError(res.status);
    if (!res.ok) throw new Error(`다운로드 실패 (${file}): HTTP ${res.status}`);

    const contentLength = Number(res.headers.get('content-length') || 0);
    const total = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;

    // Stream body to report progress and assemble Blob for cache.put under the original HF URL key
    const reader = res.body?.getReader();
    const chunks = [];
    let loaded = 0;
    if (reader) {
      while (true) {
        if (signal?.aborted) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw new DOMException('다운로드가 취소되었습니다.', 'AbortError');
        }
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        const fileFrac = total ? Math.min(1, loaded / total) : 0.5;
        onProgress({
          file, fileIndex: i, totalFiles: missing.length, loaded, total,
          fraction: (i + fileFrac) / missing.length
        });
      }
    } else {
      const buf = new Uint8Array(await res.arrayBuffer());
      chunks.push(buf);
      loaded = buf.byteLength;
    }

    const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
    const cacheHeaders = new Headers();
    cacheHeaders.set('content-type', blob.type);
    cacheHeaders.set('content-length', String(blob.size));
    await cache.put(url, new Response(blob, { status: 200, headers: cacheHeaders }));
  }

  onProgress({ file: '완료', fileIndex: missing.length, totalFiles: missing.length, loaded: 1, total: 1, fraction: 1 });
  return getPhononCacheStatus(voice);
}

export async function clearPhononCache() {
  if (typeof caches === 'undefined') return;
  await caches.delete(PHONON_CACHE_NAME);
}

export function phononRepoLinks() {
  return {
    model: PHONON_KO.repoUrl,
    voices: PHONON_KO.voicesRepoUrl
  };
}
