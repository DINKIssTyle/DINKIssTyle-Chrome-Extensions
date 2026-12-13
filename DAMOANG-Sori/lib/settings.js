/*
 * Extension settings schema, defaults, sanitization, and storage helpers.
 */
import { normalizeEndpoint } from './llm.js';

export const SETTINGS_KEY = 'sori_settings_v1';
export const HF_TOKEN_KEY = 'sori_hf_token_v1';
export const MAX_EXCLUDE_TITLE_KEYWORDS = 200;

export const DEFAULT_SETTINGS = {
  // Appearance
  theme: 'auto', // 'auto' | 'light' | 'dark'

  // TTS
  ttsEngine: 'chrome', // 'chrome' | 'os' | 'phonon'
  chromeVoice: '',
  osVoice: '',
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,

  // Phonon
  phononVoice: 'Yerin',
  phononDevice: 'auto', // 'auto' | 'webgpu' | 'cpu'
  phononTempo: 0, // -5..5
  phononLicenseAccepted: false,
  rememberHfToken: false,

  // LLM (optional)
  llmEnabled: false,
  llmProvider: 'openai', // 'openai' | 'nano'
  vlmEnabled: false,
  vlmMaxKB: 2048,
  vlmMaxEdge: 2048,
  vlmMaxImages: 3,
  llmEndpoint: 'localhost:1234',
  llmApiKey: '',
  llmModel: '',
  llmTemperature: 0.4,
  llmTemperatureAuto: true,
  presetId: 'verbatim',
  customPrompt: '',

  // Reading rules
  readComments: true,
  maxComments: 30, // 0..200
  includeReplies: true,
  skipRead: true,
  autoNextPage: true,
  postPauseSec: 2, // 0..15
  sleepAfterPosts: 0, // 0 = unlimited
  highlightDom: true,
  excludeTitleKeywords: []
};

export function normalizeExcludeTitleKeywords(raw) {
  let items;
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    items = raw.split(/[\r\n,]+/);
  } else {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_EXCLUDE_TITLE_KEYWORDS) break;
  }
  return result;
}

export function findExcludedTitleKeyword(title, keywords) {
  const haystack = String(title || '').toLowerCase();
  if (!haystack) return null;
  const list = normalizeExcludeTitleKeywords(keywords);
  for (const kw of list) {
    if (haystack.includes(kw.toLowerCase())) return kw;
  }
  return null;
}

const clamp = (v, min, max, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
};

export function sanitizeSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  if (!['auto', 'light', 'dark'].includes(s.theme)) s.theme = 'auto';
  if (!['openai', 'nano'].includes(s.llmProvider)) s.llmProvider = 'openai';
  s.vlmEnabled = Boolean(s.vlmEnabled);
  s.vlmMaxKB = Math.round(clamp(s.vlmMaxKB, 64, 10240, 2048));
  s.vlmMaxEdge = Math.round(clamp(s.vlmMaxEdge, 256, 8192, 2048));
  s.vlmMaxImages = Math.round(clamp(s.vlmMaxImages, 1, 10, 3));
  if (!['chrome', 'os', 'phonon'].includes(s.ttsEngine)) s.ttsEngine = 'chrome';
  if (!['auto', 'webgpu', 'cpu'].includes(s.phononDevice)) s.phononDevice = 'auto';
  s.rate = clamp(s.rate, 0.5, 2.0, 1.0);
  s.pitch = clamp(s.pitch, 0.5, 2.0, 1.0);
  s.volume = clamp(s.volume, 0.0, 1.0, 1.0);
  s.phononTempo = Math.round(clamp(s.phononTempo, -5, 5, 0));
  s.llmTemperature = clamp(s.llmTemperature, 0, 2, 0.4);
  s.maxComments = Math.round(clamp(s.maxComments, 0, 200, 30));
  s.postPauseSec = clamp(s.postPauseSec, 0, 15, 2);
  s.sleepAfterPosts = Math.round(clamp(s.sleepAfterPosts, 0, 500, 0));
  s.llmEndpoint = String(s.llmEndpoint || '').trim();
  s.llmApiKey = String(s.llmApiKey || '').trim();
  s.llmModel = String(s.llmModel || '').trim();
  s.customPrompt = String(s.customPrompt || '');
  s.readComments = Boolean(s.readComments);
  s.includeReplies = Boolean(s.includeReplies);
  s.skipRead = Boolean(s.skipRead);
  s.autoNextPage = Boolean(s.autoNextPage);
  s.highlightDom = Boolean(s.highlightDom);
  s.llmEnabled = Boolean(s.llmEnabled);
  s.llmTemperatureAuto = Boolean(s.llmTemperatureAuto);
  s.phononLicenseAccepted = Boolean(s.phononLicenseAccepted);
  s.rememberHfToken = Boolean(s.rememberHfToken);
  s.excludeTitleKeywords = normalizeExcludeTitleKeywords(s.excludeTitleKeywords);
  return s;
}

export async function loadSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return sanitizeSettings(data?.[SETTINGS_KEY]);
}

let saveQueue = Promise.resolve();

export function saveSettings(patch) {
  const result = saveQueue.then(() => writeSettings(patch));
  saveQueue = result.catch(() => {});
  return result;
}

async function writeSettings(patch) {
  const current = await loadSettings();
  const next = sanitizeSettings({ ...current, ...patch });
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function loadRememberedHfToken() {
  const data = await chrome.storage.local.get(HF_TOKEN_KEY);
  return String(data?.[HF_TOKEN_KEY] || '');
}

export async function saveRememberedHfToken(token) {
  const clean = String(token || '').trim();
  if (clean) await chrome.storage.local.set({ [HF_TOKEN_KEY]: clean });
  else await chrome.storage.local.remove(HF_TOKEN_KEY);
}

export async function loadPresets() {
  const url = chrome.runtime.getURL('shared/presets.json');
  const res = await fetch(url);
  const data = await res.json();
  return data.presets || [];
}

export function previewNormalizedEndpoint(raw) {
  return normalizeEndpoint(raw);
}
