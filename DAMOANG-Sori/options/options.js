import {
  SETTINGS_KEY,
  loadSettings,
  saveSettings,
  loadPresets,
  loadRememberedHfToken,
  saveRememberedHfToken,
  previewNormalizedEndpoint,
  normalizeExcludeTitleKeywords
} from '../lib/settings.js';
import { loadReadHistory, clearReadHistory } from '../lib/history.js';
import { listModels, testConnection, endpointOriginPattern } from '../lib/llm.js';
import { nanoAvailability, prepareNano } from '../lib/ai-provider.js';
import { importUserVoices, listUserVoices, deleteUserVoice, USER_VOICE_CHANGED } from '../lib/tts/phonon-user-voices.js';
import { TTSManager } from '../lib/tts/index.js';
import {
  getPhononCacheStatus,
  downloadPhononModels,
  clearPhononCache,
  setMemoryHfToken
} from '../lib/tts/phonon-download.js';

const $ = id => document.getElementById(id);
const tts = new TTSManager();
let presets = [];
let toastTimer = null;
let downloadAbort = null;
let nanoAbort = null;
let excludeKeywords = [];
let availableLlmModels = [];
let modelMenuOpen = false;
let modelActiveIndex = -1;
let modelFilterQuery = '';
let silentModelsAbort = null;
let userVoiceBusy = false;

const THEME_ORDER = ['auto', 'light', 'dark'];
const THEME_META = {
  auto: { label: '자동', icon: '../icons/ui/theme-auto.png' },
  light: { label: '라이트', icon: '../icons/ui/theme-light.png' },
  dark: { label: '다크', icon: '../icons/ui/theme-dark.png' }
};

function normalizeTheme(theme) {
  return THEME_ORDER.includes(theme) ? theme : 'auto';
}

function applyTheme(theme) {
  const normalized = normalizeTheme(theme);
  document.documentElement.dataset.theme = normalized;
  for (const input of document.querySelectorAll('input[name="theme"]')) {
    input.checked = input.value === normalized;
  }
  const meta = THEME_META[normalized];
  const iconEl = $('headerThemeIcon');
  const labelEl = $('headerThemeLabel');
  if (iconEl) iconEl.src = meta.icon;
  if (labelEl) labelEl.textContent = meta.label;
}

function flashSaved() {
  const el = $('saveToast');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

function showPhononMsg(text, kind = '') {
  const el = $('phononMsg');
  if (!text) { el.hidden = true; return; }
  el.textContent = text;
  el.className = `inline-msg ${kind}`;
  el.hidden = false;
}

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function renderExcludeKeywords(list) {
  excludeKeywords = normalizeExcludeTitleKeywords(list);
  $('excludeKeywordCount').textContent = `${excludeKeywords.length}개`;
  $('clearExcludeKeywordsBtn').hidden = excludeKeywords.length === 0;
  $('excludeKeywordEmpty').hidden = excludeKeywords.length > 0;

  const container = $('excludeKeywordList');
  container.innerHTML = '';
  for (const kw of excludeKeywords) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.setAttribute('role', 'listitem');

    const text = document.createElement('span');
    text.className = 'chip-text';
    text.textContent = kw;
    text.title = kw;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'chip-remove';
    removeBtn.textContent = '×';
    removeBtn.setAttribute('aria-label', `${kw} 제거`);
    removeBtn.addEventListener('click', () => removeExcludeKeyword(kw));

    chip.append(text, removeBtn);
    container.appendChild(chip);
  }
}

async function addExcludeKeywords(raw) {
  const incoming = normalizeExcludeTitleKeywords(raw);
  if (!incoming.length) return;
  const next = normalizeExcludeTitleKeywords([...excludeKeywords, ...incoming]);
  const changed = next.length !== excludeKeywords.length
    || next.some((kw, idx) => kw !== excludeKeywords[idx]);
  renderExcludeKeywords(next);
  if (changed) {
    await persistPatch({ excludeTitleKeywords: next });
  }
}

async function removeExcludeKeyword(keyword) {
  const next = excludeKeywords.filter(kw => kw !== keyword);
  renderExcludeKeywords(next);
  await persistPatch({ excludeTitleKeywords: next });
}

async function populateVoiceSelect(selectEl, engineId, selectedValue) {
  const voices = await tts.listVoices(engineId);
  selectEl.innerHTML = '';
  if (!voices.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(사용 가능한 한국어 음성 없음)';
    selectEl.appendChild(opt);
    return;
  }
  for (const v of voices) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.name;
    selectEl.appendChild(opt);
  }
  if (selectedValue && voices.some(v => v.id === selectedValue)) {
    selectEl.value = selectedValue;
  }
}

async function refreshUserVoiceUI() {
  const voices = await listUserVoices();
  const settings = await loadSettings();
  await populateVoiceSelect($('phononVoice'), 'phonon', settings.phononVoice);
  const container = $('userVoiceList');
  container.replaceChildren();
  if (!voices.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '아직 가져온 사용자 보이스가 없습니다.';
    container.appendChild(empty);
    return;
  }
  for (const voice of voices) {
    const row = document.createElement('div');
    row.className = 'user-voice-row';
    const details = document.createElement('div');
    details.className = 'user-voice-details';
    const title = document.createElement('strong');
    title.textContent = `${voice.name} · ${voice.locale} · ${formatBytes(voice.size)}`;
    const description = document.createElement('p');
    description.className = 'muted';
    description.textContent = voice.description || voice.filename;
    details.append(title, description);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn danger';
    remove.textContent = '삭제';
    remove.setAttribute('aria-label', `${voice.name} 사용자 보이스 삭제`);
    remove.disabled = userVoiceBusy;
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        // Update the setting first so another panel never keeps a deleted selection.
        const current = await loadSettings();
        if (current.phononVoice === voice.id) await persistPatch({ phononVoice: 'default' });
        await deleteUserVoice(voice.id);
        $('userVoiceStatus').textContent = `${voice.name} 보이스를 삭제했습니다.`;
        await refreshUserVoiceUI();
      } catch (err) {
        $('userVoiceStatus').textContent = `삭제 실패: ${err.message}`;
        remove.disabled = false;
      }
    });
    row.append(details, remove);
    container.appendChild(row);
  }
}

async function importSelectedUserVoices(event) {
  const input = event.target;
  if (!input.files?.length || userVoiceBusy) return;
  userVoiceBusy = true;
  $('userVoiceFiles').disabled = true;
  $('userVoiceFolder').disabled = true;
  $('userVoiceList').querySelectorAll('button').forEach(button => { button.disabled = true; });
  $('userVoiceStatus').textContent = '보이스 파일 확인 및 가져오는 중…';
  try {
    const result = await importUserVoices(input.files);
    const missing = result.missing.length ? ` · 파일 누락 ${result.missing.length}개 (${result.missing.slice(0, 5).join(', ')})` : '';
    const others = result.otherLanguages ? ` · 한국어 외 ${result.otherLanguages}개 제외` : '';
    $('userVoiceStatus').textContent = `${result.imported}개 보이스를 가져왔습니다${missing}${others}. 위의 Phonon 음성에서 선택해 주세요.`;
  } catch (err) {
    $('userVoiceStatus').textContent = `가져오기 실패: ${err.message}`;
  } finally {
    input.value = '';
    userVoiceBusy = false;
    $('userVoiceFiles').disabled = false;
    $('userVoiceFolder').disabled = false;
    await refreshUserVoiceUI();
  }
}

$('userVoiceFiles').addEventListener('change', importSelectedUserVoices);
$('userVoiceFolder').addEventListener('change', importSelectedUserVoices);

async function refreshPhononStatus() {
  try {
    const s = await loadSettings();
    const st = await getPhononCacheStatus(s.phononVoice);
    if (st.ready) {
      $('phononCacheStatus').textContent = `준비됨 (${st.cachedCount}/${st.totalFiles}개 파일 · ${formatBytes(st.totalBytes)})`;
    } else if (st.cachedCount > 0) {
      $('phononCacheStatus').textContent = `일부 캐시됨 (${st.cachedCount}/${st.totalFiles}개 파일 · ${formatBytes(st.totalBytes)})`;
    } else {
      $('phononCacheStatus').textContent = '미설치 (다운로드 필요)';
    }
  } catch (err) {
    $('phononCacheStatus').textContent = `확인 실패: ${err.message}`;
  }
}

async function refreshHistoryInfo() {
  const list = await loadReadHistory();
  $('historyInfo').textContent = `기록된 읽은 글: ${list.length}개 (최대 2,000개 유지)`;
}

function updateEndpointPreview() {
  const raw = $('llmEndpoint').value;
  const norm = previewNormalizedEndpoint(raw);
  $('endpointPreview').textContent = norm ? `완성된 엔드포인트: ${norm}/chat/completions` : '올바른 주소:포트를 입력해 주세요.';
}

function updatePresetUI() {
  const id = $('presetId').value;
  const p = presets.find(x => x.id === id);
  $('presetDesc').textContent = p ? p.description : '';
  $('customPromptWrap').hidden = id !== 'custom';
}

function updateTempUI() {
  const auto = $('llmTemperatureAuto').checked;
  $('llmTemperature').disabled = auto;
  $('llmTempVal').textContent = auto ? '자동' : Number($('llmTemperature').value).toFixed(1);
}

function getFilteredLlmModels() {
  if (!modelFilterQuery) return availableLlmModels;
  return availableLlmModels.filter(id => id.toLowerCase().includes(modelFilterQuery));
}

function renderModelMenu() {
  const menu = $('llmModelList');
  menu.innerHTML = '';
  const currentVal = $('llmModel').value.trim();
  const items = getFilteredLlmModels();

  if (!availableLlmModels.length) {
    const empty = document.createElement('li');
    empty.className = 'combobox-empty';
    empty.textContent = '‘연결 테스트’를 눌러 모델 목록을 불러오세요.';
    menu.appendChild(empty);
    modelActiveIndex = -1;
    return;
  }

  if (!items.length) {
    const empty = document.createElement('li');
    empty.className = 'combobox-empty';
    empty.textContent = '일치하는 모델이 없습니다.';
    menu.appendChild(empty);
    modelActiveIndex = -1;
    return;
  }

  if (modelActiveIndex >= items.length) modelActiveIndex = items.length - 1;

  items.forEach((id, idx) => {
    const li = document.createElement('li');
    li.className = 'combobox-option';
    li.setAttribute('role', 'option');
    const isSelected = id === currentVal;
    li.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    if (idx === modelActiveIndex) li.classList.add('active');

    const nameSpan = document.createElement('span');
    nameSpan.textContent = id;
    li.appendChild(nameSpan);

    if (isSelected) {
      const tag = document.createElement('span');
      tag.className = 'combobox-selected-tag';
      tag.textContent = '선택됨';
      li.appendChild(tag);
    }

    li.addEventListener('mousedown', e => {
      // Prevent input blur before selection completes.
      e.preventDefault();
    });
    li.addEventListener('click', () => selectLlmModel(id));
    menu.appendChild(li);
  });
}

function scrollActiveModelOptionIntoView() {
  const activeEl = $('llmModelList').querySelector('.combobox-option.active');
  activeEl?.scrollIntoView?.({ block: 'nearest' });
}

function openModelMenu({ filter = false } = {}) {
  if (!filter) modelFilterQuery = '';
  modelMenuOpen = true;
  const items = getFilteredLlmModels();
  const currentVal = $('llmModel').value.trim();
  const selectedIdx = items.indexOf(currentVal);
  modelActiveIndex = selectedIdx >= 0 ? selectedIdx : (items.length ? 0 : -1);

  $('llmModel').setAttribute('aria-expanded', 'true');
  $('llmModelToggleBtn').setAttribute('aria-expanded', 'true');
  $('llmModelList').hidden = false;
  renderModelMenu();
  scrollActiveModelOptionIntoView();
}

function closeModelMenu() {
  if (!modelMenuOpen) return;
  modelMenuOpen = false;
  modelActiveIndex = -1;
  modelFilterQuery = '';
  $('llmModel').setAttribute('aria-expanded', 'false');
  $('llmModelToggleBtn').setAttribute('aria-expanded', 'false');
  $('llmModelList').hidden = true;
}

async function selectLlmModel(id) {
  $('llmModel').value = id;
  closeModelMenu();
  await persistPatch({ llmModel: id });
}

async function refreshModelsSilently(settings) {
  if (!settings?.llmEnabled || settings.llmProvider !== 'openai' || !settings.llmEndpoint) return;
  const pattern = endpointOriginPattern(settings.llmEndpoint);
  if (!pattern) return;
  try {
    if (typeof chrome !== 'undefined' && chrome.permissions?.contains) {
      const hasPerm = await chrome.permissions.contains({ origins: [pattern] });
      if (!hasPerm) return;
    }
    silentModelsAbort?.abort();
    silentModelsAbort = new AbortController();
    const timer = setTimeout(() => silentModelsAbort?.abort(), 4000);
    try {
      const models = await listModels({
        endpoint: settings.llmEndpoint,
        apiKey: settings.llmApiKey,
        signal: silentModelsAbort.signal
      });
      if (Array.isArray(models) && models.length) {
        availableLlmModels = models;
        if (modelMenuOpen) renderModelMenu();
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Silent refresh: ignore offline/timeout errors without disturbing the user.
  }
}

async function requestOriginPermissionIfNeeded(endpoint) {
  const pattern = endpointOriginPattern(endpoint);
  if (!pattern) return true;
  // Invoke directly from the click handler before any awaited operation so
  // Chrome retains the user gesture required for optional host permission.
  return chrome.permissions.request({ origins: [pattern] });
}

async function persistPatch(patch) {
  await saveSettings(patch);
  flashSaved();
}

function setupSidebarNav() {
  const navItems = Array.from(document.querySelectorAll('.nav-item[data-section]'));
  const sections = navItems
    .map(item => document.getElementById(item.dataset.section))
    .filter(Boolean);

  const setActive = sectionId => {
    for (const item of navItems) {
      item.classList.toggle('active', item.dataset.section === sectionId);
    }
  };

  for (const item of navItems) {
    item.addEventListener('click', () => setActive(item.dataset.section));
  }

  if (typeof IntersectionObserver !== 'undefined' && sections.length) {
    const visible = new Set();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target.id);
        else visible.delete(entry.target.id);
      }
      const firstVisible = sections.find(sec => visible.has(sec.id));
      if (firstVisible) setActive(firstVisible.id);
    }, { rootMargin: '-90px 0px -55% 0px', threshold: 0.01 });

    for (const sec of sections) observer.observe(sec);
  }
}

function applyExternalSettings(next) {
  if (!next || typeof next !== 'object') return;
  applyTheme(next.theme);
  renderExcludeKeywords(next.excludeTitleKeywords);

  const active = document.activeElement;
  if ($('ttsEngine').value !== next.ttsEngine) $('ttsEngine').value = next.ttsEngine;
  if (next.chromeVoice && $('chromeVoice').value !== next.chromeVoice) $('chromeVoice').value = next.chromeVoice;
  if (next.osVoice && $('osVoice').value !== next.osVoice) $('osVoice').value = next.osVoice;
  if (next.phononVoice && $('phononVoice').value !== next.phononVoice) $('phononVoice').value = next.phononVoice;

  if (active !== $('rate')) {
    $('rate').value = String(next.rate);
    $('rateVal').textContent = `${Number(next.rate).toFixed(1)}x`;
  }
  if (active !== $('pitch')) {
    $('pitch').value = String(next.pitch);
    $('pitchVal').textContent = Number(next.pitch).toFixed(1);
  }
  if (active !== $('volume')) {
    $('volume').value = String(next.volume);
    $('volumeVal').textContent = `${Math.round(Number(next.volume) * 100)}%`;
  }
  if (active !== $('phononTempo')) {
    $('phononTempo').value = String(next.phononTempo);
    $('phononTempoVal').textContent = String(next.phononTempo);
  }

  $('phononLicenseAccepted').checked = Boolean(next.phononLicenseAccepted);
  $('rememberHfToken').checked = Boolean(next.rememberHfToken);
  if ($('phononDevice').value !== next.phononDevice) $('phononDevice').value = next.phononDevice;

  $('llmEnabled').checked = Boolean(next.llmEnabled);
  if ($('llmProvider').value !== next.llmProvider) {
    $('llmProvider').value = next.llmProvider;
    updateProviderUI();
  }
  $('vlmEnabled').checked = Boolean(next.vlmEnabled);
  for (const key of ['vlmMaxKB', 'vlmMaxEdge', 'vlmMaxImages']) {
    if (active !== $(key)) $(key).value = String(next[key]);
  }
  if (active !== $('llmEndpoint')) {
    $('llmEndpoint').value = next.llmEndpoint;
    updateEndpointPreview();
  }
  if (active !== $('llmApiKey')) $('llmApiKey').value = next.llmApiKey;
  if (active !== $('llmModel')) $('llmModel').value = next.llmModel;
  $('llmTemperatureAuto').checked = Boolean(next.llmTemperatureAuto);
  if (active !== $('llmTemperature')) $('llmTemperature').value = String(next.llmTemperature);
  updateTempUI();
  if (active !== $('customPrompt')) $('customPrompt').value = next.customPrompt;
  if ($('presetId').value !== next.presetId) {
    $('presetId').value = next.presetId;
    updatePresetUI();
  }

  $('readComments').checked = Boolean(next.readComments);
  $('includeReplies').checked = Boolean(next.includeReplies);
  $('skipRead').checked = Boolean(next.skipRead);
  $('autoNextPage').checked = Boolean(next.autoNextPage);
  $('highlightDom').checked = Boolean(next.highlightDom);
  if (active !== $('maxComments')) $('maxComments').value = String(next.maxComments);
  if (active !== $('postPauseSec')) $('postPauseSec').value = String(next.postPauseSec);
  if (active !== $('sleepAfterPosts')) $('sleepAfterPosts').value = String(next.sleepAfterPosts);
}

async function init() {
  setupSidebarNav();

  const s = await loadSettings();
  applyTheme(s.theme);
  renderExcludeKeywords(s.excludeTitleKeywords);

  presets = await loadPresets();

  $('ttsEngine').value = s.ttsEngine;
  await populateVoiceSelect($('chromeVoice'), 'chrome', s.chromeVoice);
  await populateVoiceSelect($('osVoice'), 'os', s.osVoice);
  await refreshUserVoiceUI();

  $('rate').value = String(s.rate);
  $('rateVal').textContent = `${s.rate.toFixed(1)}x`;
  $('pitch').value = String(s.pitch);
  $('pitchVal').textContent = s.pitch.toFixed(1);
  $('volume').value = String(s.volume);
  $('volumeVal').textContent = `${Math.round(s.volume * 100)}%`;

  $('phononLicenseAccepted').checked = s.phononLicenseAccepted;
  $('rememberHfToken').checked = s.rememberHfToken;
  $('phononDevice').value = s.phononDevice;
  $('phononTempo').value = String(s.phononTempo);
  $('phononTempoVal').textContent = String(s.phononTempo);

  if (s.rememberHfToken) {
    const savedToken = await loadRememberedHfToken();
    $('hfToken').value = savedToken;
    setMemoryHfToken(savedToken);
  }

  $('llmEnabled').checked = s.llmEnabled;
  $('llmProvider').value = s.llmProvider;
  $('vlmEnabled').checked = s.vlmEnabled;
  for (const key of ['vlmMaxKB', 'vlmMaxEdge', 'vlmMaxImages']) $(key).value = String(s[key]);
  updateProviderUI();
  $('llmEndpoint').value = s.llmEndpoint;
  $('llmApiKey').value = s.llmApiKey;
  $('llmModel').value = s.llmModel;
  $('llmTemperatureAuto').checked = s.llmTemperatureAuto;
  $('llmTemperature').value = String(s.llmTemperature);
  $('customPrompt').value = s.customPrompt;

  const presetSel = $('presetId');
  presetSel.innerHTML = '';
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.useLLM ? `${p.name} (AI)` : p.name;
    presetSel.appendChild(opt);
  }
  presetSel.value = s.presetId;

  $('readComments').checked = s.readComments;
  $('includeReplies').checked = s.includeReplies;
  $('skipRead').checked = s.skipRead;
  $('autoNextPage').checked = s.autoNextPage;
  $('highlightDom').checked = s.highlightDom;
  $('maxComments').value = String(s.maxComments);
  $('postPauseSec').value = String(s.postPauseSec);
  $('sleepAfterPosts').value = String(s.sleepAfterPosts);

  updateEndpointPreview();
  updatePresetUI();
  updateTempUI();
  await refreshPhononStatus();
  await refreshHistoryInfo();
  refreshModelsSilently(s);
}

function updateProviderUI() {
  const nano = $('llmProvider').value === 'nano';
  $('nanoSettings').hidden = !nano;
  $('openaiSettings').hidden = nano;
  if (nano) checkNano();
}

async function checkNano() {
  const result = await nanoAvailability({ images: $('vlmEnabled').checked });
  $('nanoStatus').textContent = result.message;
}

// Theme controls
for (const input of document.querySelectorAll('input[name="theme"]')) {
  input.addEventListener('change', async e => {
    if (!e.target.checked) return;
    const theme = normalizeTheme(e.target.value);
    applyTheme(theme);
    await persistPatch({ theme });
  });
}

$('headerThemeBtn').addEventListener('click', async () => {
  const current = normalizeTheme(document.documentElement.dataset.theme);
  const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
  applyTheme(next);
  await persistPatch({ theme: next });
});

// Excluded title keyword controls
$('addExcludeKeywordBtn').addEventListener('click', async () => {
  const input = $('excludeKeywordInput');
  const raw = input.value;
  input.value = '';
  await addExcludeKeywords(raw);
  input.focus();
});

$('excludeKeywordInput').addEventListener('keydown', async e => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const input = $('excludeKeywordInput');
    const raw = input.value;
    input.value = '';
    await addExcludeKeywords(raw);
  }
});

$('excludeKeywordInput').addEventListener('paste', async e => {
  const pasted = e.clipboardData?.getData('text') || '';
  if (/[\r\n,]/.test(pasted)) {
    e.preventDefault();
    await addExcludeKeywords(pasted);
  }
});

$('clearExcludeKeywordsBtn').addEventListener('click', async () => {
  renderExcludeKeywords([]);
  await persistPatch({ excludeTitleKeywords: [] });
});

$('llmProvider').addEventListener('change', async () => {
  updateProviderUI();
  await persistPatch({ llmProvider: $('llmProvider').value });
});
$('checkNanoBtn').addEventListener('click', checkNano);
$('prepareNanoBtn').addEventListener('click', async () => {
  nanoAbort = new AbortController();
  $('prepareNanoBtn').disabled = true;
  $('cancelNanoBtn').hidden = false;
  $('nanoStatus').textContent = '한국어 모델 준비 중…';
  try {
    await prepareNano({
      images: $('vlmEnabled').checked, signal: nanoAbort.signal,
      onProgress: fraction => { $('nanoStatus').textContent = `모델 다운로드 ${Math.round(fraction * 100)}%`; }
    });
    await checkNano();
  } catch (err) {
    $('nanoStatus').textContent = err.name === 'AbortError' ? '준비를 취소했습니다.'
      : `준비 실패: 한국어·입력 형식·기기 지원을 확인해 주세요. ${err.message}`;
  } finally {
    $('prepareNanoBtn').disabled = false;
    $('cancelNanoBtn').hidden = true;
    nanoAbort = null;
  }
});
$('cancelNanoBtn').addEventListener('click', () => nanoAbort?.abort());
$('vlmEnabled').addEventListener('change', async () => {
  const enabled = $('vlmEnabled').checked;
  try {
    if (enabled && !await chrome.permissions.request({ origins: ['https://*.damoang.net/*'] })) {
      $('vlmEnabled').checked = false;
      $('vlmStatus').textContent = '이미지 CDN 접근 권한이 거부되어 이미지 설명을 켜지 않았습니다.';
      return;
    }
    await persistPatch({ vlmEnabled: enabled });
    $('vlmStatus').textContent = enabled ? '크기 제한 안의 본문 이미지를 선택한 AI 모델로 설명합니다.' : '';
    if ($('llmProvider').value === 'nano') checkNano();
  } catch (err) {
    $('vlmEnabled').checked = false;
    $('vlmStatus').textContent = `이미지 설명 설정 실패: ${err.message}`;
  }
});

// Autosave bindings
const simpleBindings = [
  ['vlmMaxKB', 'change', el => ({ vlmMaxKB: Number(el.value) })],
  ['vlmMaxEdge', 'change', el => ({ vlmMaxEdge: Number(el.value) })],
  ['vlmMaxImages', 'change', el => ({ vlmMaxImages: Number(el.value) })],
  ['ttsEngine', 'change', el => ({ ttsEngine: el.value })],
  ['chromeVoice', 'change', el => ({ chromeVoice: el.value })],
  ['osVoice', 'change', el => ({ osVoice: el.value })],
  ['phononVoice', 'change', el => ({ phononVoice: el.value })],
  ['phononDevice', 'change', el => ({ phononDevice: el.value })],
  ['phononLicenseAccepted', 'change', el => ({ phononLicenseAccepted: el.checked })],
  ['llmEnabled', 'change', el => ({ llmEnabled: el.checked })],
  ['llmApiKey', 'change', el => ({ llmApiKey: el.value })],
  ['llmModel', 'change', el => ({ llmModel: el.value })],
  ['customPrompt', 'change', el => ({ customPrompt: el.value })],
  ['readComments', 'change', el => ({ readComments: el.checked })],
  ['includeReplies', 'change', el => ({ includeReplies: el.checked })],
  ['skipRead', 'change', el => ({ skipRead: el.checked })],
  ['autoNextPage', 'change', el => ({ autoNextPage: el.checked })],
  ['highlightDom', 'change', el => ({ highlightDom: el.checked })],
  ['maxComments', 'change', el => ({ maxComments: Number(el.value) })],
  ['postPauseSec', 'change', el => ({ postPauseSec: Number(el.value) })],
  ['sleepAfterPosts', 'change', el => ({ sleepAfterPosts: Number(el.value) })]
];

for (const [id, ev, toPatch] of simpleBindings) {
  $(id).addEventListener(ev, () => persistPatch(toPatch($(id))));
}

$('rate').addEventListener('input', e => { $('rateVal').textContent = `${Number(e.target.value).toFixed(1)}x`; });
$('rate').addEventListener('change', e => persistPatch({ rate: Number(e.target.value) }));

$('pitch').addEventListener('input', e => { $('pitchVal').textContent = Number(e.target.value).toFixed(1); });
$('pitch').addEventListener('change', e => persistPatch({ pitch: Number(e.target.value) }));

$('volume').addEventListener('input', e => { $('volumeVal').textContent = `${Math.round(Number(e.target.value) * 100)}%`; });
$('volume').addEventListener('change', e => persistPatch({ volume: Number(e.target.value) }));

$('phononTempo').addEventListener('input', e => { $('phononTempoVal').textContent = e.target.value; });
$('phononTempo').addEventListener('change', e => persistPatch({ phononTempo: Number(e.target.value) }));

$('llmEndpoint').addEventListener('input', updateEndpointPreview);
$('llmEndpoint').addEventListener('change', e => persistPatch({ llmEndpoint: e.target.value }));

$('llmTemperatureAuto').addEventListener('change', e => {
  updateTempUI();
  persistPatch({ llmTemperatureAuto: e.target.checked });
});
$('llmTemperature').addEventListener('input', updateTempUI);
$('llmTemperature').addEventListener('change', e => persistPatch({ llmTemperature: Number(e.target.value) }));

$('presetId').addEventListener('change', e => {
  updatePresetUI();
  persistPatch({ presetId: e.target.value });
});

$('hfToken').addEventListener('input', async e => {
  setMemoryHfToken(e.target.value);
  if ($('rememberHfToken').checked) {
    await saveRememberedHfToken(e.target.value);
  }
});

$('rememberHfToken').addEventListener('change', async e => {
  await persistPatch({ rememberHfToken: e.target.checked });
  if (e.target.checked) await saveRememberedHfToken($('hfToken').value);
  else await saveRememberedHfToken('');
});

// Test TTS button
$('testTtsBtn').addEventListener('click', async () => {
  tts.cancel();
  await tts.unlockAll();
  const s = await loadSettings();
  try {
    await tts.speak('안녕하세요. 다모앙 소리 라디오 방송 테스트입니다.', s);
  } catch (err) {
    if (err?.name !== 'AbortError') showPhononMsg(err.message, 'error');
  }
});
$('stopTtsBtn').addEventListener('click', () => tts.cancel());

// Phonon model download
$('downloadPhononBtn').addEventListener('click', async () => {
  if (!$('phononLicenseAccepted').checked) {
    showPhononMsg('먼저 CC-BY-NC 4.0 라이선스 동의 체크박스를 선택해 주세요.', 'error');
    return;
  }
  const token = $('hfToken').value.trim();
  if (!token) {
    showPhononMsg('Hugging Face Access Token(hf_...)을 입력해 주세요.', 'error');
    return;
  }
  setMemoryHfToken(token);
  downloadAbort = new AbortController();
  $('downloadPhononBtn').disabled = true;
  $('cancelDownloadBtn').hidden = false;
  $('downloadProgressWrap').hidden = false;
  showPhononMsg('', '');

  try {
    const s = await loadSettings();
    await downloadPhononModels({
      token,
      voice: s.phononVoice,
      includeAllVoices: true,
      signal: downloadAbort.signal,
      onProgress: p => {
        const pct = Math.round((p.fraction || 0) * 100);
        $('downloadProgressFill').style.width = `${pct}%`;
        const sizeInfo = p.total ? ` (${formatBytes(p.loaded)} / ${formatBytes(p.total)})` : '';
        $('downloadProgressText').textContent = `[${p.fileIndex + 1}/${p.totalFiles}] ${p.file}${sizeInfo} · ${pct}%`;
      }
    });
    showPhononMsg('한국어 모델과 6종 음성 다운로드가 완료되었습니다. 이제 토큰 없이도 오프라인으로 동작합니다.', 'ok');
    await refreshPhononStatus();
  } catch (err) {
    if (err?.name === 'AbortError') showPhononMsg('다운로드를 취소했습니다.', '');
    else showPhononMsg(err?.message || '다운로드 중 오류가 발생했습니다.', 'error');
  } finally {
    $('downloadPhononBtn').disabled = false;
    $('cancelDownloadBtn').hidden = true;
    downloadAbort = null;
  }
});

$('cancelDownloadBtn').addEventListener('click', () => downloadAbort?.abort());

$('clearPhononBtn').addEventListener('click', async () => {
  await clearPhononCache();
  showPhononMsg('Phonon 모델 캐시를 삭제했습니다.', '');
  await refreshPhononStatus();
});

// LLM connection test & model list
$('llmModelToggleBtn').addEventListener('click', () => {
  if (modelMenuOpen) {
    closeModelMenu();
  } else {
    openModelMenu({ filter: false });
    $('llmModel').focus();
  }
});

$('llmModel').addEventListener('focus', () => {
  if (availableLlmModels.length && !modelMenuOpen) {
    openModelMenu({ filter: false });
  }
});

$('llmModel').addEventListener('click', () => {
  if (availableLlmModels.length && !modelMenuOpen) {
    openModelMenu({ filter: false });
  }
});

$('llmModel').addEventListener('input', e => {
  modelFilterQuery = e.target.value.trim().toLowerCase();
  if (availableLlmModels.length) {
    if (!modelMenuOpen) {
      openModelMenu({ filter: true });
    } else {
      modelActiveIndex = 0;
      renderModelMenu();
    }
  }
});

$('llmModel').addEventListener('keydown', e => {
  const items = getFilteredLlmModels();
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!modelMenuOpen) {
      openModelMenu({ filter: false });
    } else if (items.length) {
      modelActiveIndex = (modelActiveIndex + 1) % items.length;
      renderModelMenu();
      scrollActiveModelOptionIntoView();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (!modelMenuOpen) {
      openModelMenu({ filter: false });
    } else if (items.length) {
      modelActiveIndex = modelActiveIndex <= 0 ? items.length - 1 : modelActiveIndex - 1;
      renderModelMenu();
      scrollActiveModelOptionIntoView();
    }
  } else if (e.key === 'Enter' && !e.isComposing) {
    if (modelMenuOpen && modelActiveIndex >= 0 && items[modelActiveIndex]) {
      e.preventDefault();
      selectLlmModel(items[modelActiveIndex]);
    }
  } else if (e.key === 'Escape') {
    if (modelMenuOpen) {
      e.preventDefault();
      closeModelMenu();
    }
  } else if (e.key === 'Tab') {
    closeModelMenu();
  }
});

document.addEventListener('pointerdown', e => {
  if (modelMenuOpen && !$('llmModelCombobox').contains(e.target)) {
    closeModelMenu();
  }
});

$('testLlmBtn').addEventListener('click', async () => {
  const endpoint = $('llmEndpoint').value.trim();
  const apiKey = $('llmApiKey').value.trim();
  $('llmTestStatus').textContent = '연결 확인 중…';
  try {
    const granted = await requestOriginPermissionIfNeeded(endpoint);
    if (!granted) {
      $('llmTestStatus').textContent = '호스트 권한이 거부되었습니다.';
      return;
    }
    const res = await testConnection({ endpoint, apiKey });
    $('llmTestStatus').textContent = res.message;
    availableLlmModels = Array.isArray(res.models) ? res.models : [];
    if (!$('llmModel').value && availableLlmModels.length) {
      $('llmModel').value = availableLlmModels[0];
      await persistPatch({ llmModel: availableLlmModels[0] });
    }
    if (modelMenuOpen) renderModelMenu();
  } catch (err) {
    $('llmTestStatus').textContent = `연결 실패: ${err.message}`;
  }
});

$('clearHistoryBtn').addEventListener('click', async () => {
  await clearReadHistory();
  await refreshHistoryInfo();
  flashSaved();
});

// Reflect external storage changes (e.g., sidepanel quick settings or another options tab)
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[USER_VOICE_CHANGED]) {
      refreshUserVoiceUI().catch(err => { $('userVoiceStatus').textContent = err.message; });
    }
    if (area === 'local' && changes[SETTINGS_KEY]?.newValue) {
      applyExternalSettings(changes[SETTINGS_KEY].newValue);
    }
  });
}

init();

window.addEventListener('pagehide', () => {
  nanoAbort?.abort();
  downloadAbort?.abort();
  silentModelsAbort?.abort();
  tts.dispose();
});
