import { TTSManager } from '../lib/tts/index.js';
import { Broadcaster } from '../lib/broadcaster.js';
import { loadSettings, saveSettings, loadPresets, SETTINGS_KEY } from '../lib/settings.js';

const $ = id => document.getElementById(id);

const tts = new TTSManager();
let noticeTimer = null;
let lastSegmentCount = 0;
let currentTheme = 'auto';

const THEME_CYCLE = ['auto', 'light', 'dark'];
const THEME_META = {
  auto: { icon: '../icons/ui/theme-auto.png', label: '자동' },
  light: { icon: '../icons/ui/theme-light.png', label: '라이트' },
  dark: { icon: '../icons/ui/theme-dark.png', label: '다크' }
};

function applyTheme(theme) {
  const normalized = THEME_CYCLE.includes(theme) ? theme : 'auto';
  currentTheme = normalized;
  document.documentElement.dataset.theme = normalized;
  const meta = THEME_META[normalized];
  const icon = $('themeToggleIcon');
  if (icon) icon.src = meta.icon;
  const btn = $('themeToggleBtn');
  if (btn) {
    btn.title = `테마: ${meta.label} (클릭하여 전환)`;
    btn.setAttribute('aria-label', `테마: ${meta.label} (클릭하여 전환)`);
  }
}

function showNotice(message, kind = 'info') {
  const el = $('noticeBar');
  el.textContent = message;
  el.className = `notice ${kind}`;
  el.hidden = false;
  clearTimeout(noticeTimer);
  if (kind === 'info') {
    noticeTimer = setTimeout(() => { el.hidden = true; }, 5000);
  }
}

const SECTION_NAMES = {
  title: '제목',
  author: '글쓴이',
  body: '본문',
  comment: '댓글',
  outro: '마무리'
};

function renderState(s) {
  const dot = $('statusDot');
  dot.className = `dot ${s.status}`;

  const statusLabels = {
    idle: '대기',
    loading: '불러오는 중',
    playing: '방송 중',
    paused: '일시정지',
    challenge: '확인 필요'
  };
  $('statusText').textContent = statusLabels[s.status] || s.status;

  const playIcon = $('playPauseIcon');
  const playLabel = $('playPauseLabel');
  if (s.status === 'playing') {
    if (playIcon) playIcon.src = '../icons/ui/pause.png';
    if (playLabel) playLabel.textContent = '일시정지';
  } else if (s.status === 'paused' || s.status === 'challenge') {
    if (playIcon) playIcon.src = '../icons/ui/play.png';
    if (playLabel) playLabel.textContent = '재개';
  } else {
    if (playIcon) playIcon.src = '../icons/ui/play.png';
    if (playLabel) playLabel.textContent = '방송 시작';
  }

  if (s.board) $('boardLabel').textContent = s.board;
  $('counterLabel').textContent = s.postsPlayed > 0 ? `${s.postsPlayed}번째 방송` : '';
  if (s.postTitle) $('postTitle').textContent = s.postTitle;
  $('postAuthor').textContent = s.postAuthor ? `글쓴이: ${s.postAuthor}` : '';

  const segments = Array.isArray(s.segments) ? s.segments : [];
  const total = segments.length;
  const cur = s.segmentIndex;
  const pct = total > 0 && cur >= 0 ? Math.round(((cur + 1) / total) * 100) : 0;
  $('progressFill').style.width = `${pct}%`;
  $('segCounter').textContent = total > 0 ? `${Math.max(0, cur + 1)} / ${total}` : '0 / 0';
  const curSeg = cur >= 0 ? segments[cur] : null;
  $('sectionLabel').textContent = curSeg ? (SECTION_NAMES[curSeg.section] || curSeg.section) : '-';

  $('llmBadge').hidden = !s.llmStreaming;

  const phBar = $('phononBar');
  if (s.phononProgress) {
    const p = s.phononProgress;
    const pctText = p.fraction != null ? ` ${Math.round(p.fraction * 100)}%` : '';
    phBar.textContent = `${p.message || 'Phonon 준비 중…'}${pctText}`;
    phBar.hidden = false;
  } else {
    phBar.hidden = true;
  }

  // Render script list
  const list = $('scriptList');
  if (total === 0) {
    if (lastSegmentCount !== 0) {
      list.innerHTML = '<p class="empty muted">재생을 시작하면 대본이 여기에 표시됩니다.</p>';
      lastSegmentCount = 0;
    }
    return;
  }

  if (total !== lastSegmentCount) {
    list.innerHTML = '';
    segments.forEach((seg, idx) => {
      const div = document.createElement('div');
      div.className = 'seg-item' + (idx === cur ? ' active' : '');
      div.dataset.idx = String(idx);
      const tag = document.createElement('span');
      tag.className = 'seg-tag';
      tag.textContent = SECTION_NAMES[seg.section] || seg.section;
      div.append(tag, document.createTextNode(seg.text));
      div.addEventListener('click', () => {
        broadcaster.skipSegment(idx - broadcaster.state.segmentIndex);
      });
      list.appendChild(div);
    });
    lastSegmentCount = total;
  } else {
    list.querySelectorAll('.seg-item').forEach((el, idx) => {
      const isAct = idx === cur;
      el.classList.toggle('active', isAct);
      if (isAct) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
}

const broadcaster = new Broadcaster({
  tts,
  onState: renderState,
  onNotice: showNotice
});

async function syncControlsFromSettings() {
  const settings = await loadSettings();
  const presets = await loadPresets();

  applyTheme(settings.theme || 'auto');

  $('engineSelect').value = settings.ttsEngine;
  $('rateSlider').value = String(settings.rate);
  $('rateValue').textContent = `${settings.rate.toFixed(1)}x`;
  $('maxCommentsInput').value = String(settings.maxComments);

  const presetSel = $('presetSelect');
  presetSel.innerHTML = '';
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.useLLM ? `${p.name} (AI)` : p.name;
    presetSel.appendChild(opt);
  }
  presetSel.value = settings.presetId;

  const excluded = Array.isArray(settings.excludeTitleKeywords) ? settings.excludeTitleKeywords : [];
  const filterStatus = $('filterStatus');
  if (filterStatus) {
    if (excluded.length > 0) {
      $('filterStatusText').textContent = `제목 제외 키워드 ${excluded.length}개 적용 중`;
      filterStatus.hidden = false;
    } else {
      filterStatus.hidden = true;
    }
  }
}

$('playPauseBtn').addEventListener('click', () => {
  if (broadcaster.state.status === 'playing') broadcaster.pause();
  else if (broadcaster.state.status === 'paused' || broadcaster.state.status === 'challenge') broadcaster.resume();
  else broadcaster.start();
});
$('stopBtn').addEventListener('click', () => broadcaster.stop());
$('prevSegBtn').addEventListener('click', () => broadcaster.skipSegment(-1));
$('nextSegBtn').addEventListener('click', () => broadcaster.skipSegment(1));
$('skipCommentsBtn').addEventListener('click', () => broadcaster.skipComments());
$('skipPostBtn').addEventListener('click', () => broadcaster.skipPost());
$('openOptionsBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'SORI_OPEN_OPTIONS' }));
$('filterOptionsLink')?.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'SORI_OPEN_OPTIONS' }));
$('themeToggleBtn')?.addEventListener('click', async () => {
  const next = THEME_CYCLE[(THEME_CYCLE.indexOf(currentTheme) + 1) % THEME_CYCLE.length];
  applyTheme(next);
  await saveSettings({ theme: next });
});

$('engineSelect').addEventListener('change', async e => {
  await saveSettings({ ttsEngine: e.target.value });
});
$('presetSelect').addEventListener('change', async e => {
  const presetId = e.target.value;
  const patch = { presetId };
  if (presetId !== 'verbatim') {
    const s = await loadSettings();
    if (!s.llmEnabled) {
      showNotice('AI 스타일 프리셋을 쓰려면 설정에서 OpenAI 엔드포인트를 활성화해 주세요.', 'warn');
    }
  }
  await saveSettings(patch);
});
$('rateSlider').addEventListener('input', e => {
  const v = Number(e.target.value);
  $('rateValue').textContent = `${v.toFixed(1)}x`;
});
$('rateSlider').addEventListener('change', async e => {
  await saveSettings({ rate: Number(e.target.value) });
});
$('maxCommentsInput').addEventListener('change', async e => {
  const n = Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0)));
  e.target.value = String(n);
  await saveSettings({ maxComments: n });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[SETTINGS_KEY]) {
    syncControlsFromSettings();
  }
});

// Stop broadcast cleanly when side panel closes
window.addEventListener('pagehide', () => {
  broadcaster.stop();
  tts.dispose();
});

syncControlsFromSettings();
