/*
 * Pinned Phonon Korean checkpoint and voice embeddings (same revisions as Wiki-Viewer).
 * Users must request access and accept CC-BY-NC-4.0 on Hugging Face for both repos.
 */
export const PHONON_CACHE_NAME = 'phonon-tts-v1';
export const PHONON_LICENSE_REVISION = 'phonon-40m-cc-by-nc-4.0-v1';

export const PHONON_KO = {
  repo: 'gradium/phonon-40m-ko',
  repoUrl: 'https://huggingface.co/gradium/phonon-40m-ko',
  revision: '465cbb073b089036a411a2b4884be569ef59cc3d',
  files: ['config.json', 'tokenizer.json', 'model.q8.gguf', 'default-voice.safetensors'],
  voicesRepo: 'gradium/phonon-voices',
  voicesRepoUrl: 'https://huggingface.co/gradium/phonon-voices',
  voicesRevision: 'bedb08b99d9e5470eb17fc0005b0049c7e54f748',
  voices: {
    Yerin: { file: 'm53CDWnTOObw46D8.safetensors', label: '예린 (여성)' },
    Mijin: { file: 'H0WjBRkRqKpzxPh5.safetensors', label: '미진 (여성)' },
    Hyesun: { file: 'HCTEsoihszkrGi2w.safetensors', label: '혜선 (여성)' },
    Hyunwoo: { file: '6IV9sp4Tw1mEQxLL.safetensors', label: '현우 (남성)' },
    Jinwoo: { file: 'aQtjZAz2UFAnBlsT.safetensors', label: '진우 (남성)' },
    Kyungmin: { file: 'QXVwBfAKlTCQJyrp.safetensors', label: '경민 (남성)' }
  }
};

export function phononVoiceNames() {
  return ['default', ...Object.keys(PHONON_KO.voices)];
}

export function resolvePhononVoice(voice) {
  return Object.prototype.hasOwnProperty.call(PHONON_KO.voices, voice) ? voice : 'default';
}

export function phononBaseFileUrl(file) {
  return `https://huggingface.co/${PHONON_KO.repo}/resolve/${PHONON_KO.revision}/${file}`;
}

export function phononVoiceUrl(voice) {
  const v = resolvePhononVoice(voice);
  if (v === 'default') return phononBaseFileUrl('default-voice.safetensors');
  return `https://huggingface.co/${PHONON_KO.voicesRepo}/resolve/${PHONON_KO.voicesRevision}/voices/${PHONON_KO.voices[v].file}`;
}

export function phononRequiredUrls(voice = 'default') {
  const urls = PHONON_KO.files.map(phononBaseFileUrl);
  const v = resolvePhononVoice(voice);
  if (v !== 'default') urls.push(phononVoiceUrl(v));
  return urls;
}

export function phononAllUrls() {
  return [
    ...PHONON_KO.files.map(phononBaseFileUrl),
    ...Object.keys(PHONON_KO.voices).map(phononVoiceUrl)
  ];
}

/** Convert UI tempo step (-5..5) to Phonon duration_delta conditioner. */
export function phononDurationDelta(tempo = 0) {
  if (!Number.isFinite(Number(tempo))) return 0;
  return -Math.round(Math.max(-5, Math.min(5, Number(tempo)))) / 10 || 0;
}
