/*
 * Broadcast controller state machine (runs inside the Side Panel).
 * Orchestrates Damoang tab DOM extraction, navigation, optional LLM streaming script
 * generation, TTS playback, read history, and sleep timer.
 */
import { loadSettings, loadPresets, findExcludedTitleKeyword } from './settings.js';
import { loadReadHistory, markPostRead } from './history.js';
import { buildIntroSegment, buildTemplateScript, buildLLMMessages, StreamingSegmenter } from './script-builder.js';
import { segmentItems } from './segmenter.js';
import { streamAI, aiConfigured } from './ai-provider.js';
import { describePostImages } from './vision.js';

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function urlsMatch(actualUrl, expectedUrl) {
  if (actualUrl === expectedUrl) return true;
  try {
    const a = new URL(actualUrl);
    const e = new URL(expectedUrl);
    const normHost = h => h.replace(/^www\./i, '').toLowerCase();
    const normPath = p => p.replace(/\/+$/, '') || '/';
    if (normHost(a.hostname) !== normHost(e.hostname)) return false;
    if (normPath(a.pathname) !== normPath(e.pathname)) return false;
    const expectedPage = e.searchParams.get('page');
    if (expectedPage && a.searchParams.get('page') !== expectedPage) return false;
    return true;
  } catch {
    return false;
  }
}

export class Broadcaster {
  /** @param {{tts: import('./tts/index.js').TTSManager, onState: (s:object)=>void, onNotice: (msg:string, kind?:string)=>void}} deps */
  constructor({ tts, onState, onNotice }) {
    this.tts = tts;
    this.onState = onState;
    this.onNotice = onNotice;

    this.state = {
      status: 'idle', // 'idle' | 'loading' | 'playing' | 'paused' | 'challenge'
      tabId: null,
      board: '',
      postId: '',
      postTitle: '',
      postAuthor: '',
      postsPlayed: 0,
      segments: [],
      segmentIndex: -1,
      llmStreaming: false,
      phononProgress: null
    };

    this._runAbort = null;
    this._segAbort = null;
    this._llmAbort = null;
    this._wakeQueue = null;
    this._jumpRequest = null; // { type: 'seg', index } | { type: 'skip-comments' } | { type: 'skip-post' }
    this._pauseGate = null;
    this._pauseResolve = null;
    this._presets = [];
    chrome.runtime.onMessage.addListener(msg => {
      if (msg?.type === 'SORI_TAB_REMOVED' && msg.tabId === this.state.tabId) {
        this.onNotice('다모앙 탭이 닫혀 방송을 종료했습니다.', 'info');
        this.stop();
      }
    });
  }

  _emit(patch = {}) {
    Object.assign(this.state, patch);
    this.onState({ ...this.state });
  }

  async _sendTab(tabId, message) {
    return chrome.tabs.sendMessage(tabId, message);
  }

  async start() {
    if (this.state.status === 'paused' || this.state.status === 'challenge') {
      this.resume();
      return;
    }
    this.stop();
    const abort = new AbortController();
    this._runAbort = abort;
    this._emit({ status: 'loading', postsPlayed: 0 });

    try {
      await this.tts.unlockAll();
      this._presets = await loadPresets();
      if (abort.signal.aborted) return;
      const ensured = await chrome.runtime.sendMessage({ type: 'SORI_ENSURE_TAB' });
      if (abort.signal.aborted) return;
      if (!ensured?.ok) throw new Error(ensured?.error || '다모앙 탭을 찾을 수 없습니다.');
      this._emit({ tabId: ensured.tabId });
      await this._loop(ensured.tabId, abort.signal);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        this.onNotice(err?.message || '방송 중 오류가 발생했습니다.', 'error');
      }
    } finally {
      if (this._runAbort === abort) {
        this._clearTabHighlight();
        this._emit({ status: 'idle', llmStreaming: false, phononProgress: null });
        this._runAbort = null;
      }
    }
  }

  pause() {
    if (this.state.status !== 'playing') return;
    this.tts.pause();
    this._pauseGate = new Promise(r => { this._pauseResolve = r; });
    this._emit({ status: 'paused' });
  }

  resume() {
    if (this.state.status !== 'paused' && this.state.status !== 'challenge') return;
    this.tts.resume();
    this._pauseResolve?.();
    this._pauseResolve = null;
    this._pauseGate = null;
    this._emit({ status: 'playing' });
  }

  stop() {
    this._pauseResolve?.();
    this._pauseResolve = null;
    this._pauseGate = null;
    this._llmAbort?.abort();
    this._segAbort?.abort();
    this._runAbort?.abort();
    this._wakeQueue?.();
    this._jumpRequest = null;
    this._runAbort = null;
    this.tts.cancel();
    this._clearTabHighlight();
    this._emit({
      status: 'idle',
      segments: [],
      segmentIndex: -1,
      llmStreaming: false,
      phononProgress: null
    });
  }

  skipSegment(delta) {
    if (this.state.status !== 'playing' && this.state.status !== 'paused') return;
    const nextIdx = Math.max(0, this.state.segmentIndex + delta);
    this._jumpRequest = { type: 'seg', index: nextIdx };
    if (this.state.status === 'paused') this.resume();
    this._segAbort?.abort();
    this.tts.cancel();
    this._wakeQueue?.();
  }

  skipComments() {
    if (this.state.status !== 'playing' && this.state.status !== 'paused') return;
    this._jumpRequest = { type: 'skip-comments' };
    if (this.state.status === 'paused') this.resume();
    this._segAbort?.abort();
    this.tts.cancel();
    this._wakeQueue?.();
  }

  skipPost() {
    if (this.state.status !== 'playing' && this.state.status !== 'paused') return;
    this._jumpRequest = { type: 'skip-post' };
    if (this.state.status === 'paused') this.resume();
    this._llmAbort?.abort();
    this._segAbort?.abort();
    this.tts.cancel();
    this._wakeQueue?.();
  }

  _clearTabHighlight() {
    if (this.state.tabId) {
      this._sendTab(this.state.tabId, { type: 'SORI_CLEAR_HIGHLIGHT' }).catch(() => {});
    }
  }

  async _waitIfPaused(signal) {
    if (!this._pauseGate) return;
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    let onAbort;
    try {
      await Promise.race([
        this._pauseGate,
        new Promise((_, reject) => {
          onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
        })
      ]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async _handleChallenge(signal) {
    this.onNotice('Cloudflare 사람 확인이 필요합니다. 다모앙 탭에서 확인을 완료한 뒤 재개를 눌러 주세요.', 'warn');
    this._pauseGate = new Promise(r => { this._pauseResolve = r; });
    this._emit({ status: 'challenge' });
    await this._waitIfPaused(signal);
  }

  _selectNextTargetFromList(posts, pagination, currentId, { skipRead = false, visited = [], excludeTitleKeywords = [] } = {}) {
    const seen = new Set(visited.map(String));
    const ok = p => !seen.has(String(p.id))
      && !(skipRead && p.read)
      && !findExcludedTitleKeyword(p.title, excludeTitleKeywords);
    const idx = currentId ? posts.findIndex(p => String(p.id) === String(currentId)) : -1;
    const candidates = idx >= 0 ? posts.slice(idx + 1) : posts;
    const hit = candidates.find(ok);
    if (hit) return { type: 'post', post: hit };
    const current = Number(pagination?.current) || 1;
    return { type: 'nextPage', page: current + 1, hasNext: Boolean(pagination?.hasNext) };
  }

  async _resolveNextTarget(tabId, currentId, settings, visited, signal) {
    const excludeTitleKeywords = settings.excludeTitleKeywords || [];
    if (excludeTitleKeywords.length > 0) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const listRes = await this._sendTab(tabId, { type: 'SORI_EXTRACT_LIST' });
      if (listRes?.challenge) return { challenge: true };
      if (listRes?.ok && Array.isArray(listRes.posts)) {
        return {
          nextTarget: this._selectNextTargetFromList(listRes.posts, listRes.pagination, currentId, {
            skipRead: settings.skipRead,
            visited,
            excludeTitleKeywords
          })
        };
      }
    }

    const localExcluded = new Set(visited.map(String));
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const res = await this._sendTab(tabId, {
        type: 'SORI_NEXT_TARGET',
        currentId,
        skipRead: settings.skipRead,
        visited: Array.from(localExcluded)
      });
      if (res?.challenge) return { challenge: true };
      const target = res?.nextTarget || null;
      if (target?.type === 'post' && target.post &&
          findExcludedTitleKeyword(target.post.title, excludeTitleKeywords)) {
        const id = String(target.post.id ?? '');
        if (!id || localExcluded.has(id)) return { nextTarget: null };
        localExcluded.add(id);
        continue;
      }
      return { nextTarget: target };
    }
  }

  async _loop(tabId, signal) {
    const skippedIds = new Set();
    while (!signal.aborted) {
      const settings = await loadSettings();
      const ping = await this._sendTab(tabId, { type: 'SORI_PING' });
      if (ping?.challenge) {
        await this._handleChallenge(signal);
        continue;
      }

      // If we're on a board list page, pick the first eligible post and navigate to it
      if (ping?.pageInfo?.type !== 'post') {
        const visited = settings.skipRead ? await loadReadHistory() : [];
        const effectiveVisited = skippedIds.size ? [...visited, ...skippedIds] : visited;
        const res = await this._resolveNextTarget(tabId, null, settings, effectiveVisited, signal);
        if (res?.challenge) { await this._handleChallenge(signal); continue; }
        const moved = await this._navigateTarget(tabId, res?.nextTarget, settings, ping?.pageInfo?.slug, signal, skippedIds);
        if (!moved) {
          this.onNotice('더 이상 읽을 게시물이 없어 방송을 마칩니다.', 'info');
          return;
        }
        continue;
      }

      // Extract current post
      const visited = settings.skipRead ? await loadReadHistory() : [];
      const effectiveVisited = skippedIds.size ? [...visited, ...skippedIds] : visited;
      const extracted = await this._sendTab(tabId, {
        type: 'SORI_EXTRACT_POST',
        options: {
          maxComments: settings.readComments ? settings.maxComments : 0,
          includeReplies: settings.includeReplies
        },
        nextOptions: {
          skipRead: settings.skipRead,
          visited: effectiveVisited
        }
      });
      if (extracted?.challenge) { await this._handleChallenge(signal); continue; }
      let playedPost = false;
      if (!extracted?.ok || !extracted.post) {
        this.onNotice('게시물 본문을 찾지 못했습니다. 다음 글로 이동합니다.', 'warn');
      } else {
        const post = extracted.post;
        const matchedKeyword = findExcludedTitleKeyword(post.title, settings.excludeTitleKeywords);
        if (matchedKeyword) {
          if (post.id) skippedIds.add(String(post.id));
          this.onNotice(`제외 키워드("${matchedKeyword}")가 포함된 게시물을 건너뜁니다.`, 'info');
        } else {
          const postNum = this.state.postsPlayed + 1;
          this._emit({
            status: 'playing',
            board: post.board,
            postId: post.id,
            postTitle: post.title,
            postAuthor: post.author,
            segments: [],
            segmentIndex: -1
          });

          await this._playPost(tabId, post, postNum, settings, signal);
          if (signal.aborted) return;

          await markPostRead(post.id);
          this._emit({ postsPlayed: postNum });
          playedPost = true;

          // Sleep timer check
          if (settings.sleepAfterPosts > 0 && postNum >= settings.sleepAfterPosts) {
            this.onNotice(`설정한 ${settings.sleepAfterPosts}개 게시물 방송을 완료했습니다.`, 'info');
            return;
          }
        }
      }

      // Reload fresh settings before pausing/selecting next post so live keyword edits apply immediately
      const nextSettings = await loadSettings();
      if (signal.aborted) return;

      // Pause between posts (skip pause when no post was played, e.g. excluded post)
      if (playedPost && nextSettings.postPauseSec > 0) {
        await sleep(nextSettings.postPauseSec * 1000, signal);
      }

      // Move to next post or next page
      let nextTarget = extracted?.nextTarget || null;
      const keywords = nextSettings.excludeTitleKeywords || [];
      const needsRefresh = !nextTarget
        || (nextTarget.type === 'nextPage' && !nextTarget.hasNext)
        || (nextTarget.type === 'post' && nextTarget.post &&
            (skippedIds.has(String(nextTarget.post.id)) ||
             findExcludedTitleKeyword(nextTarget.post.title, keywords)));
      if (needsRefresh) {
        const freshVisited = nextSettings.skipRead ? await loadReadHistory() : [];
        const nextVisited = skippedIds.size ? [...freshVisited, ...skippedIds] : freshVisited;
        const resolved = await this._resolveNextTarget(
          tabId,
          extracted?.post?.id || ping?.pageInfo?.postId || null,
          nextSettings,
          nextVisited,
          signal
        );
        if (resolved?.challenge) { await this._handleChallenge(signal); continue; }
        nextTarget = resolved?.nextTarget || null;
      }

      const moved = await this._navigateTarget(
        tabId,
        nextTarget,
        nextSettings,
        extracted?.post?.slug || ping?.pageInfo?.slug,
        signal,
        skippedIds
      );
      if (!moved) {
        this.onNotice('게시판의 끝에 도달해 방송을 마칩니다.', 'info');
        return;
      }
    }
  }

  async _waitForNavigation(tabId, url, signal) {
    const deadline = Date.now() + 15000;
    while (!signal.aborted && Date.now() < deadline) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (urlsMatch(tab.url, url) && tab.status === 'complete') {
          const ensured = await chrome.runtime.sendMessage({ type: 'SORI_ENSURE_TAB', tabId });
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          if (ensured?.ok) {
            const ready = await this._sendTab(tabId, { type: 'SORI_WAIT_READY' });
            if (ready?.challenge) { await this._handleChallenge(signal); return; }
            if (ready?.ok) return;
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        // The old document may disappear between get() and sendMessage().
      }
      await sleep(200, signal);
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new Error('페이지 이동을 확인하지 못했습니다. 다모앙 탭을 확인해 주세요.');
  }

  async _navigateTarget(tabId, target, settings, slug, signal, skippedIds = new Set()) {
    while (target) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      this._emit({ status: 'loading' });

      if (target.type === 'post' && target.post) {
        const nav = await this._sendTab(tabId, {
          type: 'SORI_NAVIGATE_POST',
          url: target.post.url,
          id: target.post.id
        });
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (nav?.challenge) { await this._handleChallenge(signal); return true; }
        if (!nav?.ok) throw new Error('페이지 이동에 실패했습니다.');
        if (nav?.fullReload) {
          await this._waitForNavigation(tabId, nav.url, signal);
        }
        return true;
      }

      if (target.type === 'nextPage') {
        if (!settings.autoNextPage || !target.hasNext) return false;
        this.onNotice(`${target.page}페이지로 이동합니다.`, 'info');
        const nav = await this._sendTab(tabId, {
          type: 'SORI_NAVIGATE_NEXT_PAGE',
          page: target.page,
          slug
        });
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (nav?.challenge) { await this._handleChallenge(signal); return true; }
        if (!nav?.ok) throw new Error('페이지 이동에 실패했습니다.');
        if (nav?.fullReload) {
          await this._waitForNavigation(tabId, nav.url, signal);
        }
        // Now on the next page (list or post with updated list below) — pick the first eligible row
        const visited = settings.skipRead ? await loadReadHistory() : [];
        const effectiveVisited = skippedIds.size ? [...visited, ...skippedIds] : visited;
        const nextRes = await this._resolveNextTarget(tabId, null, settings, effectiveVisited, signal);
        if (nextRes?.challenge) { await this._handleChallenge(signal); return true; }
        const nextTarget = nextRes?.nextTarget;
        if (nextTarget?.type === 'post' ||
            (nextTarget?.type === 'nextPage' && nextTarget.page > target.page)) {
          target = nextTarget;
          continue;
        }
        return false;
      }
      return false;
    }
    return false;
  }

  async _playPost(tabId, post, postNum, settings, signal) {
    const maxLen = settings.ttsEngine === 'phonon' ? 160 : 240;
    const skipNumbers = settings.ttsEngine === 'phonon';
    const preset = this._presets.find(p => p.id === settings.presetId) || this._presets[0] || { id: 'verbatim', useLLM: false };
    const useLLM = Boolean(settings.llmEnabled && preset.useLLM && aiConfigured(settings));

    let active = true;
    let postLlmAbort = null;
    let captionAbort = null;
    const abortCaption = () => captionAbort?.abort();
    let llmTask = Promise.resolve();
    const segments = [];
    let streamDone = false;
    let notifyQueue = null;
    const wake = () => { notifyQueue?.(); notifyQueue = null; };

    this._wakeQueue = wake;

    try {
      if (settings.vlmEnabled && aiConfigured(settings)) {
        captionAbort = new AbortController();
        this._llmAbort = captionAbort;
        signal.addEventListener('abort', abortCaption, { once: true });
        if (signal.aborted) captionAbort.abort();
        this._emit({ llmStreaming: true });
        try {
          post = await describePostImages(post, settings, {
            signal: captionAbort.signal,
            onNotice: (message, kind) => { if (active && !captionAbort.signal.aborted) this.onNotice(message, kind); }
          });
        } catch (err) {
          if (captionAbort.signal.aborted) {
            if (this._jumpRequest?.type === 'skip-post') this._jumpRequest = null;
            return;
          }
          throw err;
        }
        if (this._llmAbort === captionAbort) this._llmAbort = null;
        if (signal.aborted) return;
        this._emit({ llmStreaming: false });
      } else if (settings.vlmEnabled) {
        this.onNotice('이미지 설명을 사용하려면 AI 공급자와 모델을 설정해 주세요.', 'warn');
      }
      if (!useLLM) {
        const built = buildTemplateScript(post, {
          maxLen,
          postNumber: postNum,
          skipNumbers,
          readComments: settings.readComments && settings.maxComments > 0
        });
        segments.push(...built.segments);
        streamDone = true;
        this._emit({ segments: [...segments] });
      } else {
        // LLM mode: queue intro immediately while streaming script in background
        const { normalized, messages } = buildLLMMessages(post, preset, {
          customPrompt: settings.customPrompt,
          skipNumbers,
          readComments: settings.readComments && settings.maxComments > 0
        });
        segments.push(...segmentItems([buildIntroSegment(normalized, postNum)], { maxLen }));
        this._emit({ segments: [...segments], llmStreaming: true });

        const llmAbort = new AbortController();
        this._llmAbort = llmAbort;
        postLlmAbort = llmAbort;
        const onParentAbort = () => llmAbort.abort();
        signal.addEventListener('abort', onParentAbort, { once: true });

        const segmenter = new StreamingSegmenter({ maxLen });

        // Kick off streaming in background
        llmTask = (async () => {
          try {
            await streamAI(
              settings,
              messages,
              {
                signal: llmAbort.signal,
                onDelta: delta => {
                  if (!active || signal.aborted || llmAbort.signal.aborted) return;
                  const news = segmenter.push(delta);
                  if (news.length) {
                    segments.push(...news);
                    this._emit({ segments: [...segments] });
                    wake();
                  }
                }
              }
            );
            if (!active || llmAbort.signal.aborted) return;
            const tail = segmenter.flush();
            if (tail.length) {
              segments.push(...tail);
              this._emit({ segments: [...segments] });
            }
          } catch (err) {
            if (active && !llmAbort.signal.aborted && err?.name !== 'AbortError') {
              this.onNotice(`LLM 대본 생성 실패(${err.message}) — 원문으로 대체합니다.`, 'warn');
              const fallback = buildTemplateScript(post, {
                maxLen, postNumber: postNum, skipNumbers,
                readComments: settings.readComments && settings.maxComments > 0
              });
              // The intro may span multiple template segments.
              segments.push(...fallback.segments.filter(s => s.section !== 'title'));
              this._emit({ segments: [...segments] });
            }
          } finally {
            signal.removeEventListener('abort', onParentAbort);
            streamDone = true;
            if (active && !signal.aborted) this._emit({ llmStreaming: false });
            wake();
          }
        })();
      }

      let skipComments = false;
      let i = 0;
      while (!signal.aborted) {
        await this._waitIfPaused(signal);

        // Handle user jump/skip requests
        if (this._jumpRequest) {
          const req = this._jumpRequest;
          this._jumpRequest = null;
          if (req.type === 'skip-post') return;
          if (req.type === 'skip-comments') {
            skipComments = true;
          } else if (req.type === 'seg') {
            i = Math.max(0, Math.min(req.index, segments.length));
          }
        }

        if (i >= segments.length) {
          if (streamDone) break;
          await new Promise(resolve => {
            const done = () => {
              signal.removeEventListener('abort', done);
              if (notifyQueue === done) notifyQueue = null;
              resolve();
            };
            notifyQueue = done;
            signal.addEventListener('abort', done, { once: true });
            if (signal.aborted || this._jumpRequest || streamDone) done();
          });
          continue;
        }

        const seg = segments[i];
        if (skipComments && seg.section === 'comment') { i++; continue; }
        this._emit({ segmentIndex: i });

        // Reload fresh playback settings (rate, volume, highlight) so live changes apply immediately
        const liveSettings = await loadSettings();
        if (signal.aborted) return;
        await this._waitIfPaused(signal);
        if (this._jumpRequest) continue;
        if (liveSettings.highlightDom) {
          this._sendTab(tabId, { type: 'SORI_HIGHLIGHT', section: seg.section, idx: seg.idx }).catch(() => {});
        }

        const segAbort = new AbortController();
        this._segAbort = segAbort;
        const forwardAbort = () => segAbort.abort();
        signal.addEventListener('abort', forwardAbort, { once: true });
        if (signal.aborted) segAbort.abort();

        try {
          await this.tts.speak(seg.text, liveSettings, {
            signal: segAbort.signal,
            onProgress: p => {
              if (active && !segAbort.signal.aborted) this._emit({ phononProgress: p?.phase === 'ready' ? null : p });
            }
          });
        } catch (err) {
          if (err?.name !== 'AbortError') throw err;
          // If aborted due to jump/skip, handle on next iteration without advancing i
          if (this._jumpRequest) continue;
          if (signal.aborted) return;
        } finally {
          signal.removeEventListener('abort', forwardAbort);
          if (this._segAbort === segAbort) this._segAbort = null;
        }

        if (!this._jumpRequest && seg.pauseAfterMs > 0) {
          try { await sleep(seg.pauseAfterMs, signal); } catch { return; }
        }
        if (!this._jumpRequest) i++;
      }
    } finally {
      if (active && !signal.aborted) this._emit({ llmStreaming: false });
      active = false;
      postLlmAbort?.abort();
      captionAbort?.abort();
      signal.removeEventListener('abort', abortCaption);
      wake();
      if (this._wakeQueue === wake) this._wakeQueue = null;
      if (this._llmAbort === postLlmAbort || this._llmAbort === captionAbort) this._llmAbort = null;
      // The fetch abort settles the producer; its callbacks are guarded above.
      void llmTask.catch(() => {});
    }
  }
}
