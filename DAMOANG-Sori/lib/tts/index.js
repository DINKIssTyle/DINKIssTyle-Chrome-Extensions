import { applyPronunciationDict, normalizeOrdinals, stripHangulJamo } from '../normalize.js';
import { ChromeTTSEngine } from './engine-chrome-tts.js';
import { PhononTTSEngine } from './engine-phonon.js';

export class TTSManager {
  constructor() {
    this.engines = {
      chrome: new ChromeTTSEngine('chrome'),
      os: new ChromeTTSEngine('os'),
      phonon: new PhononTTSEngine()
    };
    this.currentId = 'chrome';
  }

  get(id) {
    return this.engines[id] || this.engines.chrome;
  }

  async unlockAll() {
    await this.engines.phonon.unlock().catch(() => {});
  }

  async listVoices(engineId) {
    return this.get(engineId).listVoices();
  }

  async speak(text, settings, { signal, onProgress } = {}) {
    // Includes generated intros and LLM output, which bypass normalizePost().
    if (settings.pronunciationDict) {
      text = applyPronunciationDict(text, settings.pronunciationDict);
    }
    text = stripHangulJamo(normalizeOrdinals(text))
      .replace(/\s+([.,?!])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return;
    const id = settings.ttsEngine || 'chrome';
    this.currentId = id;
    const engine = this.get(id);
    if (id === 'phonon') {
      return engine.speak(text, {
        voice: settings.phononVoice,
        device: settings.phononDevice,
        tempo: settings.phononTempo,
        volume: settings.volume,
        silenceSpecialChars: settings.phononSilenceSpecialChars ?? true,
        signal,
        onProgress
      });
    }
    const voice = id === 'chrome' ? settings.chromeVoice : settings.osVoice;
    return engine.speak(text, {
      voice,
      rate: settings.rate,
      pitch: settings.pitch,
      volume: settings.volume,
      signal
    });
  }

  pause() {
    this.get(this.currentId).pause();
  }

  resume() {
    this.get(this.currentId).resume();
  }

  cancel() {
    Object.values(this.engines).forEach(e => e.cancel());
  }

  dispose() {
    Object.values(this.engines).forEach(e => e.dispose());
  }
}
