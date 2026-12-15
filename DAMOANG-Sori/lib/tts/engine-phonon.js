/*
 * On-device Phonon TTS engine running inside the Side Panel (WASM + WebAudio).
 * Reads pre-downloaded checkpoints from Cache Storage (`phonon-tts-v1`).
 */
import {
  PHONON_KO,
  phononBaseFileUrl,
  phononDurationDelta,
  phononVoiceUrl,
  resolvePhononVoice
} from './phonon-models.js';
import { getPhononCacheStatus } from './phonon-download.js';
import { listUserVoices, getUserVoice, isUserVoiceId } from './phonon-user-voices.js';
import { sanitizeForPhonon } from '../normalize.js';

async function loadVendorPhonon(options) {
  const url = chrome.runtime.getURL('vendor/phonon-tts/index.js');
  const mod = await import(url);
  return mod.PhononTTS.load(options);
}

export class PhononTTSEngine {
  constructor({ loadVendor = loadVendorPhonon, cacheStatus = getPhononCacheStatus } = {}) {
    this._loadVendor = loadVendor;
    this._cacheStatus = cacheStatus;
    this.preparedVoice = null;
    this.id = 'phonon';
    this.instance = null;
    this.loadedKey = '';
    this.audio = null;
    this.gain = null;
    this.sources = new Set();
    this.stream = null;
    this.cursor = 0;
    this._paused = false;
    this._generation = 0;
    this._disposeVersion = 0;
    this._prepareQueue = Promise.resolve();
  }

  supported() {
    return typeof window !== 'undefined' && typeof Worker !== 'undefined' &&
      typeof WebAssembly !== 'undefined' && Boolean(window.AudioContext);
  }

  async listVoices() {
    return [
      { id: 'default', name: '기본 음성 (Default)', lang: 'ko', remote: false },
      ...Object.entries(PHONON_KO.voices).map(([id, meta]) => ({
        id,
        name: `${id} · ${meta.label}`,
        lang: 'ko',
        remote: false
      })),
      ...(await listUserVoices()).map(voice => ({
        id: voice.id, name: `사용자 · ${voice.name}`, lang: 'ko', remote: false
      }))
    ];
  }

  async unlock() {
    if (!this.audio) {
      this.audio = new AudioContext();
      this.gain = this.audio.createGain();
      this.gain.connect(this.audio.destination);
    }
    if (this.audio.state === 'suspended') {
      await this.audio.resume();
    }
  }

  prepare(options = {}) {
    const version = this._disposeVersion;
    const task = this._prepareQueue.then(() => {
      if (version !== this._disposeVersion) throw new DOMException('Aborted', 'AbortError');
      return this._prepare(options);
    });
    this._prepareQueue = task.catch(() => {});
    return task;
  }

  async _prepare({ voice = 'Yerin', device = 'auto', tempo = 0, onProgress = () => {} } = {}) {
    if (!this.supported()) throw new Error('이 브라우저에서는 Phonon WASM TTS를 지원하지 않습니다.');
    const custom = isUserVoiceId(voice) ? await getUserVoice(voice) : null;
    const resolvedVoice = custom?.id || resolvePhononVoice(voice);
    const baseVoice = custom ? 'default' : resolvedVoice;
    const delta = phononDurationDelta(tempo);
    const key = `${resolvedVoice}|${custom?.digest || 'builtin'}|${device}|${delta}`;
    if (this.instance && this.loadedKey === key) return;

    const status = await this._cacheStatus(baseVoice);
    if (!status.ready) {
      throw new Error('Phonon 한국어 모델이 아직 다운로드되지 않았습니다. 설정에서 먼저 다운로드해 주세요.');
    }

    if (this.instance) {
      this.instance.dispose();
      this.instance = null;
      this.loadedKey = '';
    }

    const version = this._disposeVersion;
    onProgress({ phase: 'loading', fraction: null, message: 'Phonon 모델 불러오는 중…' });
    const instance = await this._loadVendor({
      lang: 'ko',
      device,
      quant: 'q8',
      cache: true,
      conditions: { duration_delta: delta },
      model: {
        config: phononBaseFileUrl('config.json'),
        tokenizer: phononBaseFileUrl('tokenizer.json'),
        weights: { q8: phononBaseFileUrl('model.q8.gguf') },
        voices: { [baseVoice]: phononVoiceUrl(baseVoice) },
        defaultVoice: baseVoice
      },
      onProgress: p => {
        const frac = p?.total ? p.loaded / p.total : null;
        onProgress({ phase: 'restoring', fraction: frac, message: 'Phonon 모델 초기화 중…' });
      }
    });
    try {
      if (version !== this._disposeVersion) throw new DOMException('Aborted', 'AbortError');
      if (custom) await instance.addVoice(custom.id, custom.blob);
      if (version !== this._disposeVersion) throw new DOMException('Aborted', 'AbortError');
    } catch (err) {
      instance.dispose();
      if (err?.name === 'AbortError') throw err;
      throw new Error(`사용자 보이스를 불러오지 못했습니다. Phonon 호환 파일인지 확인해 주세요. ${err.message}`);
    }
    this.preparedVoice = resolvedVoice;
    this.instance = instance;
    this.loadedKey = key;
    onProgress({ phase: 'ready', fraction: 1, message: 'Phonon 준비 완료' });
  }

  async speak(text, {
    voice = 'Yerin',
    device = 'auto',
    tempo = 0,
    volume = 1.0,
    pronunciationDict,
    silenceSpecialChars = true,
    signal,
    onProgress
  } = {}) {
    const clean = sanitizeForPhonon(text, { pronunciationDict, silenceSpecialChars });
    if (!clean) return;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const generation = this._generation;
    const checkCancelled = () => {
      if (signal?.aborted || generation !== this._generation) throw new DOMException('Aborted', 'AbortError');
    };
    await this.unlock();
    checkCancelled();
    await this.prepare({ voice, device, tempo, onProgress });
    checkCancelled();

    if (this.gain) this.gain.gain.value = Math.max(0, Math.min(1, Number(volume) ?? 1));
    this.cursor = this.audio.currentTime;

    const resolvedVoice = this.preparedVoice || resolvePhononVoice(voice);
    const stream = this.instance.stream(clean, { voice: resolvedVoice, signal });
    this.stream = stream;
    void stream.done.catch(() => undefined);

    const onAbort = () => {
      try { stream.cancel(); } catch { /* ignore */ }
      this._stopSources();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const playbacks = [];
    let finalPlayback = Promise.resolve();
    try {
      for await (const pcm of stream) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (!pcm || !pcm.length) continue;
        finalPlayback = this._schedule(pcm, stream.sampleRate);
        playbacks.push(finalPlayback);
        while (!signal?.aborted && this.cursor - this.audio.currentTime > 2 && playbacks.length) {
          await playbacks.shift();
        }
      }
      await stream.done;
      await finalPlayback;
      checkCancelled();
    } catch (err) {
      try { stream.cancel(); } catch { /* ignore */ }
      this._stopSources();
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (this.stream === stream) this.stream = null;
    }
  }

  _schedule(samples, sampleRate) {
    const ctx = this.audio;
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain || ctx.destination);
    const start = Math.max(this.cursor, ctx.currentTime + 0.025);
    this.cursor = start + samples.length / sampleRate;
    this.sources.add(src);
    return new Promise(resolve => {
      src.addEventListener('ended', () => {
        this.sources.delete(src);
        try { src.disconnect(); } catch { /* ignore */ }
        resolve();
      }, { once: true });
      src.start(start);
    });
  }

  _stopSources() {
    for (const s of this.sources) {
      try { s.stop(); } catch { /* ignore */ }
    }
    this.sources.clear();
    this.cursor = 0;
  }

  pause() {
    this._paused = true;
    if (this.audio && this.audio.state === 'running') {
      void this.audio.suspend();
    }
  }

  resume() {
    this._paused = false;
    if (this.audio && this.audio.state === 'suspended') {
      void this.audio.resume();
    }
  }

  cancel() {
    this._generation++;
    this._paused = false;
    try { this.stream?.cancel(); } catch { /* ignore */ }
    this.stream = null;
    this._stopSources();
  }

  dispose() {
    this._disposeVersion++;
    this.cancel();
    try { this.instance?.dispose(); } catch { /* ignore */ }
    this.instance = null;
    this.loadedKey = '';
    this.preparedVoice = null;
    if (this.audio) {
      void this.audio.close();
      this.audio = null;
      this.gain = null;
    }
  }
}
