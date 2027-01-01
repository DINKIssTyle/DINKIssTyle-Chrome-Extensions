const DEFAULT_SETTINGS = {
  showHoverButton: true,
  enableShortcut: true,
  sizePreset: 'medium',
  lastWidth: 640,
  lastHeight: 360,
  allowVideoPipFallback: true
};

let currentTabId = null;
let currentSettings = { ...DEFAULT_SETTINGS };

const statusBadge = document.getElementById('statusBadge');
const siteNameEl = document.getElementById('siteName');
const videoStatusEl = document.getElementById('videoStatus');
const toggleBtn = document.getElementById('toggleBtn');
const toggleBtnText = document.getElementById('toggleBtnText');
const feedbackMsg = document.getElementById('feedbackMsg');

const showHoverButtonInput = document.getElementById('showHoverButton');
const enableShortcutInput = document.getElementById('enableShortcut');
const allowVideoPipFallbackInput = document.getElementById('allowVideoPipFallback');
const presetButtons = Array.from(document.querySelectorAll('.preset-btn'));

function showFeedback(text, isError = false) {
  feedbackMsg.textContent = text;
  feedbackMsg.classList.toggle('error', isError);
  feedbackMsg.hidden = false;
}

function hideFeedback() {
  feedbackMsg.hidden = true;
}

async function sendToTab(tabId, payload) {
  return chrome.runtime.sendMessage({
    type: 'ENSURE_AND_SEND',
    tabId,
    payload
  });
}

function renderSettings(settings) {
  showHoverButtonInput.checked = Boolean(settings.showHoverButton);
  enableShortcutInput.checked = Boolean(settings.enableShortcut);
  allowVideoPipFallbackInput.checked = Boolean(settings.allowVideoPipFallback);
  presetButtons.forEach((btn) => {
    btn.classList.toggle('selected', btn.dataset.size === settings.sizePreset);
  });
}

async function saveSettings(partial) {
  currentSettings = { ...currentSettings, ...partial };
  await chrome.storage.local.set({ mediaPipSettings: currentSettings });
  renderSettings(currentSettings);
  if (currentTabId) {
    try {
      await sendToTab(currentTabId, {
        type: 'SETTINGS_UPDATED',
        settings: currentSettings
      });
    } catch {
      // Ignore restricted tabs
    }
  }
}

function renderStatus(res) {
  if (!res || !res.ok) {
    statusBadge.textContent = 'Unavailable';
    statusBadge.className = 'badge badge-idle';
    siteNameEl.textContent = 'Unsupported page';
    videoStatusEl.textContent = 'Not accessible';
    toggleBtn.disabled = true;
    if (res?.error) showFeedback(res.error, true);
    return;
  }

  siteNameEl.textContent = res.siteName || 'Web Page';

  if (res.isOpen) {
    statusBadge.textContent = res.mode === 'video' ? 'Video PiP' : 'PiP Active';
    statusBadge.className = 'badge badge-active';
    videoStatusEl.textContent = 'Playing in floating window';
    toggleBtn.disabled = false;
    toggleBtn.classList.add('is-active');
    toggleBtnText.textContent = 'Return to Tab';
    return;
  }

  toggleBtn.classList.remove('is-active');
  toggleBtnText.textContent = 'Open Media PiP';

  if (res.hasVideo) {
    statusBadge.textContent = 'Ready';
    statusBadge.className = 'badge badge-ready';
    videoStatusEl.textContent = 'Video player detected';
    toggleBtn.disabled = false;
  } else {
    statusBadge.textContent = 'No Video';
    statusBadge.className = 'badge badge-idle';
    videoStatusEl.textContent = 'No playable video found';
    toggleBtn.disabled = true;
  }
}

async function init() {
  const stored = await chrome.storage.local.get('mediaPipSettings');
  currentSettings = { ...DEFAULT_SETTINGS, ...(stored.mediaPipSettings || {}) };
  renderSettings(currentSettings);

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    renderStatus({ ok: false, error: 'Could not find an active tab.' });
    return;
  }
  currentTabId = tab.id;

  const res = await sendToTab(currentTabId, { type: 'GET_STATUS' });
  renderStatus(res);
}

toggleBtn.addEventListener('click', async () => {
  if (!currentTabId) return;
  hideFeedback();
  toggleBtn.disabled = true;

  const res = await sendToTab(currentTabId, {
    type: 'TOGGLE_PIP',
    source: 'popup'
  });

  if (!res?.ok) {
    showFeedback(res?.error || 'Failed to launch Media PiP.', true);
    toggleBtn.disabled = false;
    return;
  }

  if (res.pendingUserGesture) {
    showFeedback('Click the "Open Media PiP" banner shown at the top of the page. (Required by browser security)', false);
    setTimeout(() => window.close(), 900);
    return;
  }

  const status = await sendToTab(currentTabId, { type: 'GET_STATUS' });
  renderStatus(status);
});

showHoverButtonInput.addEventListener('change', () => {
  saveSettings({ showHoverButton: showHoverButtonInput.checked });
});

enableShortcutInput.addEventListener('change', () => {
  saveSettings({ enableShortcut: enableShortcutInput.checked });
});

allowVideoPipFallbackInput.addEventListener('change', () => {
  saveSettings({ allowVideoPipFallback: allowVideoPipFallbackInput.checked });
});

presetButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    saveSettings({ sizePreset: btn.dataset.size });
  });
});

init();
