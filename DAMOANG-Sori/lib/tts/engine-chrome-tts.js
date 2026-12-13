/*
 * Chrome TTS (remote Google voices) and OS TTS (local system voices) backed by `chrome.tts`.
 * Both share the same engine implementation, differing only in voice filtering (`remote: true` vs `false`).
 */

function isKoreanVoice(v) {
  return /^ko(?:[-_]|$)/i.test(v?.lang || '');
}

export function getChromeTtsVoices(mode = 'chrome') {
  return new Promise(resolve => {
    if (!chrome?.tts?.getVoices) { resolve([]); return; }
    chrome.tts.getVoices(voices => {
      const all = Array.isArray(voices) ? voices : [];
      const ko = all.filter(isKoreanVoice);
      const wantRemote = mode === 'chrome';
      const filtered = ko.filter(v => Boolean(v.remote) === wantRemote);
      // Fallback: if no Korean voices match the remote filter, expose all Korean voices so user isn't stuck
      const list = filtered.length ? filtered : ko;
      resolve(list.map(v => ({
        id: v.voiceName,
        name: v.voiceName,
        lang: v.lang || 'ko-KR',
        remote: Boolean(v.remote)
      })));
    });
  });
}

export class ChromeTTSEngine {
  /** @param {'chrome'|'os'} id */
  constructor(id) {
    this.id = id;
    this._activeReject = null;
    this._paused = false;
  }

  async listVoices() {
    return getChromeTtsVoices(this.id);
  }

  async speak(text, { voice = '', rate = 1.0, pitch = 1.0, volume = 1.0, signal } = {}) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const voices = await this.listVoices();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chosenVoice = voice && voices.some(v => v.id === voice)
      ? voice
      : (voices[0]?.id || undefined);

    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        this._activeReject = null;
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        try { chrome.tts.stop(); } catch { /* ignore */ }
        done(new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this._activeReject = () => done(new DOMException('Aborted', 'AbortError'));

      const opts = {
        lang: 'ko-KR',
        rate: Math.max(0.5, Math.min(2.0, Number(rate) || 1.0)),
        pitch: Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0)),
        volume: Math.max(0.0, Math.min(1.0, Number(volume) ?? 1.0)),
        onEvent: ev => {
          if (!ev) return;
          if (ev.type === 'end') done();
          else if (ev.type === 'interrupted' || ev.type === 'cancelled') {
            done(new DOMException('Cancelled', 'AbortError'));
          } else if (ev.type === 'error') {
            done(new Error(ev.errorMessage || 'TTS 재생 오류'));
          }
        }
      };
      if (chosenVoice) opts.voiceName = chosenVoice;

      try {
        chrome.tts.speak(clean, opts, () => {
          if (chrome.runtime?.lastError) {
            done(new Error(chrome.runtime.lastError.message));
          }
        });
      } catch (e) {
        done(e);
      }
    });
  }

  pause() {
    this._paused = true;
    try { chrome.tts.pause(); } catch { /* ignore */ }
  }

  resume() {
    this._paused = false;
    try { chrome.tts.resume(); } catch { /* ignore */ }
  }

  cancel() {
    this._paused = false;
    try { chrome.tts.stop(); } catch { /* ignore */ }
    this._activeReject?.();
    this._activeReject = null;
  }

  dispose() {
    this.cancel();
  }
}
