/*
 * Background Service Worker:
 * - Opens Side Panel when toolbar icon is clicked.
 * - Ensures content scripts are injected into already-open Damoang tabs.
 * - Relays tab navigation / closure events to the Side Panel.
 */

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.action.onClicked.addListener(async tab => {
  if (!tab?.id) return;
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch { /* fallback if behavior already opened it */ }
});

function isDamoangUrl(url) {
  return /^https:\/\/(?:www\.)?damoang\.net(\/|$)/i.test(String(url || ''));
}

async function ensureContentScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'SORI_PING' });
    if (pong?.ok) return true;
  } catch { /* not injected yet */ }
  await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/content.css'] });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/damoang-dom.js', 'content/content.js']
  });
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'SORI_ENSURE_TAB') {
    (async () => {
      try {
        const tab = msg.tabId
          ? await chrome.tabs.get(msg.tabId)
          : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        if (!tab?.id || !isDamoangUrl(tab.url)) {
          sendResponse({ ok: false, error: '다모앙(damoang.net) 탭을 먼저 열어 주세요.' });
          return;
        }
        await ensureContentScript(tab.id);
        sendResponse({ ok: true, tabId: tab.id, url: tab.url });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || '탭 연결에 실패했습니다.' });
      }
    })();
    return true;
  }

  if (msg.type === 'SORI_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return;
  }

  // Forward PAGE_READY from content script with sender.tab.id
  if (msg.type === 'SORI_PAGE_READY' && sender?.tab?.id) {
    chrome.runtime.sendMessage({
      type: 'SORI_TAB_READY',
      tabId: sender.tab.id,
      url: msg.url,
      pageType: msg.pageType,
      challenge: Boolean(msg.challenge)
    }).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  chrome.runtime.sendMessage({ type: 'SORI_TAB_REMOVED', tabId }).catch(() => {});
});
