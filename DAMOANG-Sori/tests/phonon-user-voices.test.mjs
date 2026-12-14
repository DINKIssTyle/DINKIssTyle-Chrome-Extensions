import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceCatalog, validateVoiceBytes, importUserVoices, listUserVoices,
  getUserVoice, deleteUserVoice, USER_VOICE_CACHE, USER_VOICE_CHANGED } from '../lib/tts/phonon-user-voices.js';
import { PhononTTSEngine } from '../lib/tts/engine-phonon.js';

const definition = { filename: 'voices/Pobulli.safetensors', name: '포불리', voice_id: 'pobulli', language: 'ko', locale: 'ko-kr', description: '차분한 음성' };
function catalog(rows = [definition]) {
  return new File([rows.map(row => JSON.stringify(row)).join('\n')], 'voices.jsonl');
}
function voiceFile(name = 'Pobulli.safetensors', value = 0) {
  const header = new TextEncoder().encode(JSON.stringify({ speaker_wavs: { dtype: 'F32', shape: [1, 1, 1], data_offsets: [0, 4] } }));
  const bytes = new Uint8Array(8 + header.length + 4);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(header.length), true);
  bytes.set(header, 8);
  new DataView(bytes.buffer).setFloat32(8 + header.length, value, true);
  return new File([bytes], name);
}
function folderFile(file, path) {
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}
function storage(t) {
  const stores = new Map();
  const previousCache = globalThis.caches;
  const previousChrome = globalThis.chrome;
  globalThis.caches = { async open(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const data = stores.get(name);
    const key = input => typeof input === 'string' ? input : input.url;
    return {
      async put(url, response) { data.set(key(url), response.clone()); },
      async match(url) { return data.get(key(url))?.clone(); },
      async keys() { return [...data.keys()].map(url => new Request(url)); },
      async delete(url) { return data.delete(key(url)); }
    };
  } };
  const changes = [];
  globalThis.chrome = { storage: { local: { async set(data) { changes.push(data); } } } };
  t.after(() => {
    if (previousCache === undefined) delete globalThis.caches; else globalThis.caches = previousCache;
    if (previousChrome === undefined) delete globalThis.chrome; else globalThis.chrome = previousChrome;
  });
  return { stores, changes };
}

test('JSONL supports the supplied catalog fields, CRLF/BOM and Korean filtering', () => {
  const data = '\uFEFF' + JSON.stringify({ ...definition, language: 'en' }) + '\r\n\r\n' + JSON.stringify(definition);
  const parsed = parseVoiceCatalog(data);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].id, 'user:pobulli');
  assert.equal(parsed.entries[0].name, '포불리');
  assert.equal(parsed.entries[0].description, '차분한 음성');
  assert.equal(parsed.otherLanguages, 1);
});

test('JSONL rejects malformed records, duplicate IDs and unsafe paths', () => {
  assert.throws(() => parseVoiceCatalog('{bad}'), /1번째 줄/);
  assert.throws(() => parseVoiceCatalog(JSON.stringify(definition) + '\n' + JSON.stringify(definition)), /중복/);
  for (const filename of ['../evil.safetensors', '/absolute.safetensors', 'https://host/voice.safetensors']) {
    assert.throws(() => parseVoiceCatalog(JSON.stringify({ ...definition, filename })), /filename/);
  }
});

test('JSONL without its voice files gives an actionable error without writing anything', async t => {
  const { stores } = storage(t);
  await assert.rejects(importUserVoices([catalog()]), /정의만으로는 재생할 수 없습니다/);
  assert.equal(stores.size, 0);
});

test('safetensors container checks reject truncated headers and invalid tensor offsets', async () => {
  const valid = await voiceFile().arrayBuffer();
  assert.doesNotThrow(() => validateVoiceBytes(valid));
  assert.throws(() => validateVoiceBytes(valid.slice(0, 10)), /헤더 길이/);
  const invalidHeader = new TextEncoder().encode(JSON.stringify({ emb: { dtype: 'F32', shape: [1], data_offsets: [0, 100] } }));
  const bad = new Uint8Array(8 + invalidHeader.length);
  new DataView(bad.buffer).setBigUint64(0, BigInt(invalidHeader.length), true);
  bad.set(invalidHeader, 8);
  assert.throws(() => validateVoiceBytes(bad.buffer), /텐서 정보/);
});

test('folder import persists voice metadata and bytes without HTTP, with missing-file reporting', async t => {
  const { stores, changes } = storage(t);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('local import must not use HTTP'));
  const result = await importUserVoices([
    folderFile(catalog([definition, { ...definition, voice_id: 'missing', name: '누락', filename: 'voices/missing.safetensors' }]), 'phonon-voices/voices.jsonl'),
    folderFile(voiceFile(), 'phonon-voices/voices/Pobulli.safetensors')
  ]);
  assert.equal(result.imported, 1);
  assert.deepEqual(result.missing, ['누락']);
  assert.ok(stores.has(USER_VOICE_CACHE));
  const listed = await listUserVoices();
  assert.equal(listed[0].name, '포불리');
  assert.equal(changes.length, 1);
  assert.ok(changes[0][USER_VOICE_CHANGED]);
  const restored = await getUserVoice('user:pobulli');
  assert.deepEqual(await restored.blob.arrayBuffer(), await voiceFile().arrayBuffer());
});

test('flat file import updates the same ID, detects content changes and deletes only user data', async t => {
  storage(t);
  await importUserVoices([catalog(), voiceFile()]);
  const old = await getUserVoice('user:pobulli');
  await importUserVoices([catalog([{ ...definition, name: '새 이름' }]), voiceFile(undefined, 0.5)]);
  const next = await getUserVoice('user:pobulli');
  assert.equal((await listUserVoices()).length, 1);
  assert.equal(next.name, '새 이름');
  assert.notEqual(next.digest, old.digest);
  await deleteUserVoice('user:pobulli');
  assert.deepEqual(await listUserVoices(), []);
  await assert.rejects(getUserVoice('user:pobulli'), /찾지 못했습니다/);
});

test('ambiguous basenames and invalid batches are rejected before storing any voices', async t => {
  const { stores } = storage(t);
  await assert.rejects(importUserVoices([catalog(), voiceFile(), voiceFile()]), /여러 개/);
  await assert.rejects(importUserVoices([
    catalog([definition, { ...definition, voice_id: 'bad', filename: 'voices/bad.safetensors' }]),
    voiceFile(), new File(['not a safetensor'], 'bad.safetensors')
  ]), /bad.safetensors/);
  assert.equal(stores.size, 0);
});

test('Phonon uses imported bytes via addVoice, reuses the prepared model and refreshes replaced voices', async t => {
  storage(t);
  await importUserVoices([catalog(), voiceFile()]);
  let loads = 0;
  let disposed = 0;
  const added = [];
  const engine = new PhononTTSEngine({
    cacheStatus: async voice => { assert.equal(voice, 'default'); return { ready: true }; },
    loadVendor: async options => {
      loads++;
      assert.equal(options.model.defaultVoice, 'default');
      return { async addVoice(id, blob) { added.push({ id, size: blob.size }); }, dispose() { disposed++; } };
    }
  });
  engine.supported = () => true;
  assert.ok((await engine.listVoices()).some(v => v.id === 'user:pobulli' && v.name.includes('포불리')));
  await engine.prepare({ voice: 'user:pobulli' });
  assert.equal(engine.preparedVoice, 'user:pobulli');
  assert.equal(added[0].id, 'user:pobulli');
  assert.equal(added[0].size, voiceFile().size);
  await engine.prepare({ voice: 'user:pobulli' });
  assert.equal(loads, 1);
  await importUserVoices([catalog(), voiceFile(undefined, 0.75)]);
  await engine.prepare({ voice: 'user:pobulli' });
  assert.equal(loads, 2);
  assert.equal(disposed, 1);
  await deleteUserVoice('user:pobulli');
  await assert.rejects(engine.prepare({ voice: 'user:pobulli' }), /찾지 못했습니다/);
  engine.dispose();
});

test('Phonon disposes a failed custom voice load and reports incompatibility', async t => {
  storage(t);
  await importUserVoices([catalog(), voiceFile()]);
  let disposed = false;
  const engine = new PhononTTSEngine({
    cacheStatus: async () => ({ ready: true }),
    loadVendor: async () => ({ async addVoice() { throw new Error('unsupported tensor'); }, dispose() { disposed = true; } })
  });
  engine.supported = () => true;
  await assert.rejects(engine.prepare({ voice: 'user:pobulli' }), /Phonon 호환 파일/);
  assert.equal(disposed, true);
  assert.equal(engine.instance, null);
});
