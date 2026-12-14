// User imports are local-only, separate from the downloadable model cache.
export const USER_VOICE_CACHE = 'sori-phonon-user-voices-v1';
export const USER_VOICE_CHANGED = 'sori_user_voices_changed_v1';
export const MAX_VOICE_BYTES = 32 * 1024 * 1024;
const META_HEADER = 'x-sori-voice';
const KEY_BASE = 'https://sori.invalid/phonon-user-voices/';

export function isUserVoiceId(id) {
  return /^user:[A-Za-z0-9_-]{1,128}$/.test(String(id || ''));
}

/** JSONL is metadata, not audio. Only Korean entries belong to the Korean engine. */
export function parseVoiceCatalog(text) {
  const entries = [];
  const ids = new Set();
  let otherLanguages = 0;
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.length > 5000) throw new Error('음성 목록이 너무 큽니다. 최대 5,000줄까지 가져올 수 있습니다.');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let row;
    try { row = JSON.parse(lines[i]); } catch { throw new Error(`voices.jsonl ${i + 1}번째 줄의 JSON이 올바르지 않습니다.`); }
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${i + 1}번째 줄은 음성 정의 객체여야 합니다.`);
    const language = String(row.language || row.locale || '').toLowerCase();
    if (!/^ko(?:[-_]|$)/.test(language)) { otherLanguages++; continue; }
    const voiceId = String(row.voice_id || '').trim();
    const filename = String(row.filename || '').replace(/\\/g, '/');
    const name = String(row.name || '').trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(voiceId) || !name || name.length > 120 ||
        !/\.safetensors$/i.test(filename) || filename.startsWith('/') ||
        filename.split('/').some(part => !part || part === '.' || part === '..') || /[:\x00-\x1f]/.test(filename)) {
      throw new Error(`${i + 1}번째 줄의 voice_id, name 또는 filename을 확인해 주세요.`);
    }
    if (ids.has(voiceId)) throw new Error(`중복 voice_id: ${voiceId}`);
    ids.add(voiceId);
    entries.push({ id: `user:${voiceId}`, voiceId, filename, name,
      language: 'ko', locale: String(row.locale || 'ko-kr').slice(0, 40),
      gender: String(row.gender || '').slice(0, 40), age: String(row.age || '').slice(0, 80),
      description: String(row.description || '').slice(0, 2000) });
  }
  if (!entries.length) throw new Error('목록에서 한국어(language: ko) 음성을 찾지 못했습니다.');
  return { entries, otherLanguages };
}

/** Validate the container before storing; Phonon validates tensor compatibility on load. */
export function validateVoiceBytes(buffer) {
  if (buffer.byteLength < 10 || buffer.byteLength > MAX_VOICE_BYTES) throw new Error('보이스 파일 크기가 올바르지 않습니다. 최대 32MB입니다.');
  const view = new DataView(buffer);
  const size = view.getBigUint64(0, true);
  if (size > BigInt(Math.min(buffer.byteLength - 8, 1024 * 1024))) throw new Error('safetensors 헤더 길이가 올바르지 않습니다.');
  let header;
  try { header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, Number(size)))); }
  catch { throw new Error('safetensors 헤더를 읽을 수 없습니다.'); }
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('safetensors 헤더 형식이 올바르지 않습니다.');
  const tensors = Object.entries(header).filter(([key]) => key !== '__metadata__');
  const payloadSize = buffer.byteLength - 8 - Number(size);
  if (!tensors.length) throw new Error('보이스 파일에 텐서가 없습니다.');
  for (const [, tensor] of tensors) {
    const offsets = tensor?.data_offsets;
    if (!Array.isArray(tensor?.shape) || !tensor.shape.every(n => Number.isSafeInteger(n) && n >= 0) ||
        typeof tensor.dtype !== 'string' || !Array.isArray(offsets) || offsets.length !== 2 ||
        !offsets.every(n => Number.isSafeInteger(n) && n >= 0 && n <= payloadSize) || offsets[0] > offsets[1]) {
      throw new Error('safetensors 텐서 정보가 올바르지 않습니다.');
    }
  }
}

function cacheKey(id) {
  if (!isUserVoiceId(id)) throw new Error('잘못된 사용자 음성 ID입니다.');
  return KEY_BASE + encodeURIComponent(id);
}

async function openStore() {
  if (typeof caches === 'undefined') throw new Error('이 환경에서는 사용자 보이스 저장소를 사용할 수 없습니다.');
  return caches.open(USER_VOICE_CACHE);
}

function readMetadata(response) {
  try { return JSON.parse(decodeURIComponent(response.headers.get(META_HEADER))); }
  catch { throw new Error('저장된 사용자 음성 정보를 읽지 못했습니다. 다시 가져와 주세요.'); }
}

export async function listUserVoices() {
  if (typeof caches === 'undefined') return [];
  const cache = await openStore();
  const result = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    const meta = readMetadata(response);
    if (isUserVoiceId(meta.id)) result.push(meta);
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getUserVoice(id) {
  const response = await (await openStore()).match(cacheKey(id));
  if (!response) throw new Error('사용자 보이스 파일을 찾지 못했습니다. 설정에서 다시 가져와 주세요.');
  return { ...readMetadata(response), blob: await response.blob() };
}

async function notifyChange() {
  // Refresh voice menus in other open extension pages; the audio never lives in storage.local.
  await chrome.storage.local.set({ [USER_VOICE_CHANGED]: crypto.randomUUID() });
}

/** Import a folder, or a multi-selection containing JSONL and matching safetensors. */
export async function importUserVoices(fileList) {
  const files = Array.from(fileList || []);
  const catalogs = files.filter(file => /\.jsonl$/i.test(file.name));
  if (catalogs.length !== 1) throw new Error('voices.jsonl 파일 한 개와 연결된 .safetensors 파일을 함께 선택해 주세요.');
  if (catalogs[0].size > 2 * 1024 * 1024) throw new Error('음성 정의 파일은 2MB 이하여야 합니다.');
  const { entries, otherLanguages } = parseVoiceCatalog(await catalogs[0].text());
  const selected = [];
  const missing = [];
  let totalBytes = 0;
  for (const entry of entries) {
    // Folder picks have relative paths; flat file picks match the basename only when unambiguous.
    const exact = files.filter(file => {
      const path = file.webkitRelativePath || '';
      return path === entry.filename || path.endsWith('/' + entry.filename);
    });
    const matches = exact.length ? exact : files.filter(file => file.name === entry.filename.split('/').at(-1));
    if (matches.length > 1) throw new Error(`${entry.filename}에 해당하는 파일이 여러 개입니다. 폴더를 확인해 주세요.`);
    if (!matches.length) { missing.push(entry.name); continue; }
    const file = matches[0];
    if (file.size > MAX_VOICE_BYTES) throw new Error(`${file.name}: 보이스 파일은 32MB 이하여야 합니다.`);
    totalBytes += file.size;
    if (totalBytes > 128 * 1024 * 1024) throw new Error('한 번에 가져오는 보이스의 총 용량은 128MB 이하여야 합니다.');
    const bytes = await file.arrayBuffer();
    try { validateVoiceBytes(bytes); } catch (err) { throw new Error(`${file.name}: ${err.message}`); }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    selected.push({ meta: { ...entry, digest, size: bytes.byteLength }, bytes });
  }
  if (!selected.length) throw new Error('음성 정의만으로는 재생할 수 없습니다. voices.jsonl과 voices 폴더의 .safetensors를 함께 선택해 주세요.');
  const cache = await openStore();
  for (const { meta, bytes } of selected) {
    await cache.put(cacheKey(meta.id), new Response(bytes, { headers: {
      'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength),
      [META_HEADER]: encodeURIComponent(JSON.stringify(meta))
    } }));
  }
  await notifyChange();
  return { imported: selected.length, missing, otherLanguages };
}

export async function deleteUserVoice(id) {
  await (await openStore()).delete(cacheKey(id));
  await notifyChange();
}
