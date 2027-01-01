const CONTEXT_MENU_ID = 'media-pip-toggle';

const DEFAULT_SETTINGS = {
  showHoverButton: true,
  enableShortcut: true,
  sizePreset: 'medium',
  lastWidth: 640,
  lastHeight: 360,
  allowVideoPipFallback: true
};

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Open in Media PiP',
      contexts: ['page', 'video', 'frame']
    });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  setupContextMenu();
  const stored = await chrome.storage.local.get('mediaPipSettings');
  if (!stored.mediaPipSettings) {
    await chrome.storage.local.set({ mediaPipSettings: DEFAULT_SETTINGS });
  }
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenu();
});

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
      return true;
    } catch (err) {
      console.warn('[Media PiP] Failed to inject content script:', err);
      return false;
    }
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) return;
  const ready = await ensureContentScript(tab.id);
  if (!ready) return;

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: 'TOGGLE_PIP',
      source: 'contextMenu'
    });
  } catch (err) {
    console.warn('[Media PiP] Context menu toggle failed:', err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'PIP_STATE_CHANGED' && sender.tab?.id) {
    const tabId = sender.tab.id;
    if (message.isOpen) {
      chrome.action.setBadgeText({ tabId, text: 'ON' });
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#38bdf8' });
    } else {
      chrome.action.setBadgeText({ tabId, text: '' });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'ENSURE_AND_SEND' && message.tabId) {
    (async () => {
      const ready = await ensureContentScript(message.tabId);
      if (!ready) {
        sendResponse({ ok: false, error: 'Cannot run on this page.' });
        return;
      }
      try {
        const res = await chrome.tabs.sendMessage(message.tabId, message.payload);
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Failed to communicate with the page.' });
      }
    })();
    return true;
  }

  return false;
});
