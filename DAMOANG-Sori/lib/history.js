/*
 * Tracks recently read Damoang post IDs in chrome.storage.local (capped at 2000).
 */
const HISTORY_KEY = 'sori_read_history_v1';
const MAX_HISTORY = 2000;

export async function loadReadHistory() {
  const data = await chrome.storage.local.get(HISTORY_KEY);
  const list = Array.isArray(data?.[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
  return list.map(String);
}

export async function markPostRead(postId) {
  const id = String(postId || '').trim();
  if (!id) return;
  const list = await loadReadHistory();
  const filtered = list.filter(x => x !== id);
  filtered.push(id);
  const trimmed = filtered.length > MAX_HISTORY ? filtered.slice(-MAX_HISTORY) : filtered;
  await chrome.storage.local.set({ [HISTORY_KEY]: trimmed });
}

export async function clearReadHistory() {
  await chrome.storage.local.remove(HISTORY_KEY);
}
