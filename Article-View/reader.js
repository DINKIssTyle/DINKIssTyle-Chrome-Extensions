// reader.js - Reader window logic

(async function () {
    // DOM Elements
    const siteName = document.getElementById("siteName");
    const articleTitle = document.getElementById("articleTitle");
    const articleMeta = document.getElementById("articleMeta");
    const articleBody = document.getElementById("articleBody");
    const readerContent = document.querySelector(".reader-content");
    const zoomOut = document.getElementById("zoomOut");
    const zoomIn = document.getElementById("zoomIn");
    const fontToggle = document.getElementById("fontToggle");
    const themeToggle = document.getElementById("themeToggle");
    const fullscreenToggle = document.getElementById("fullscreenToggle");
    const savePdf = document.getElementById("savePdf");

    // TTS Elements
    const ttsToggle = document.getElementById("ttsToggle");
    const ttsBar = document.getElementById("ttsBar");
    const ttsPlayPause = document.getElementById("ttsPlayPause");
    const ttsIconPlay = document.getElementById("ttsIconPlay");
    const ttsIconPause = document.getElementById("ttsIconPause");
    const ttsSeek = document.getElementById("ttsSeek");
    const ttsCounter = document.getElementById("ttsCounter");
    const ttsRateBtn = document.getElementById("ttsRate");
    const ttsClose = document.getElementById("ttsClose");

    // Advanced Settings Modal Elements
    const advSettings = document.getElementById("advSettings");
    const advModal = document.getElementById("advModal");
    const customFontInput = document.getElementById("customFont");
    const lineHeightInput = document.getElementById("lineHeight");
    const lineHeightDefault = document.getElementById("lineHeightDefault");
    const advReset = document.getElementById("advReset");
    const advSave = document.getElementById("advSave");

    // State
    let currentFont = localStorage.getItem("articleView_font") || "sans";
    let currentTheme = localStorage.getItem("articleView_theme") || "auto";
    let currentZoom = parseFloat(localStorage.getItem("articleView_zoom") || "1");
    let customFontName = localStorage.getItem("articleView_customFont") || "";
    let lineHeight = localStorage.getItem("articleView_lineHeight") || "";

    // Defaults
    const DEFAULT_LINE_HEIGHT = "1.8";

    // Theme order: auto -> light -> dark -> auto ...
    const themeOrder = ["auto", "light", "dark"];
    const themeLabels = { auto: "Auto", light: "Light", dark: "Dark" };
    const themeTitles = { auto: "테마: 자동 (시스템)", light: "테마: 라이트", dark: "테마: 다크" };
    if (!themeOrder.includes(currentTheme)) {
        currentTheme = "auto";
    }

    // Zoom limits
    const ZOOM_MIN = 0.6;
    const ZOOM_MAX = 1.6;
    const ZOOM_STEP = 0.1;

    // Initialize
    async function init() {
        // Load article data from storage
        const data = await chrome.storage.session.get("articleData");
        const article = data?.articleData;

        if (!article || !article.success) {
            articleBody.innerHTML = "<p>Could not load article content.</p>";
            return;
        }

        // Set content
        siteName.textContent = article.siteName || "";
        articleTitle.textContent = article.title || "Untitled";
        articleMeta.innerHTML = `<a href="${article.url}" target="_blank">${article.url}</a>`;
        articleBody.innerHTML = article.content || "";

        // Apply saved preferences
        applyFont(currentFont);
        applyTheme(currentTheme);
        applyZoom(currentZoom);
        applyAdvancedSettings();

        // Auto-start TTS if it was active in the previous Article View session
        if (localStorage.getItem("articleView_ttsAutoPlay") === "true") {
            autoStartTts();
        }
    }

    // Zoom controls - scales entire article area like Ctrl+/-
    function applyZoom(scale) {
        currentZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, scale));
        readerContent.style.transform = `scale(${currentZoom})`;
        readerContent.style.transformOrigin = "top center";
        localStorage.setItem("articleView_zoom", currentZoom.toString());
    }

    zoomOut.addEventListener("click", () => {
        applyZoom(currentZoom - ZOOM_STEP);
    });

    zoomIn.addEventListener("click", () => {
        applyZoom(currentZoom + ZOOM_STEP);
    });

    // Font toggle
    function applyFont(font) {
        currentFont = font;
        document.body.classList.remove("font-serif", "font-sans");
        document.body.classList.add(`font-${font}`);
        fontToggle.querySelector(".btn-label").textContent = font === "serif" ? "Serif" : "Sans";
        localStorage.setItem("articleView_font", font);
    }

    fontToggle.addEventListener("click", () => {
        const nextFont = currentFont === "sans" ? "serif" : "sans";
        applyFont(nextFont);
    });

    // Theme toggle (Auto -> Light -> Dark)
    function applyTheme(theme) {
        currentTheme = themeOrder.includes(theme) ? theme : "auto";
        document.body.classList.remove("theme-light", "theme-dark", "theme-auto");
        document.body.classList.add(`theme-${currentTheme}`);
        themeToggle.querySelector(".btn-label").textContent = themeLabels[currentTheme];
        themeToggle.title = themeTitles[currentTheme];
        themeToggle.querySelectorAll(".theme-icon").forEach((icon) => {
            icon.hidden = icon.dataset.themeIcon !== currentTheme;
        });
        localStorage.setItem("articleView_theme", currentTheme);
    }

    themeToggle.addEventListener("click", () => {
        const currentIndex = themeOrder.indexOf(currentTheme);
        const nextIndex = (currentIndex + 1) % themeOrder.length;
        applyTheme(themeOrder[nextIndex]);
    });

    // Fullscreen toggle
    function updateFullscreenButton() {
        const isFullscreen = !!document.fullscreenElement;
        fullscreenToggle.title = isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen";
        const enterIcon = fullscreenToggle.querySelector('[data-fs-icon="enter"]');
        const exitIcon = fullscreenToggle.querySelector('[data-fs-icon="exit"]');
        if (enterIcon) enterIcon.hidden = isFullscreen;
        if (exitIcon) exitIcon.hidden = !isFullscreen;
    }

    fullscreenToggle.addEventListener("click", async () => {
        try {
            if (!document.fullscreenElement) {
                await document.documentElement.requestFullscreen();
            } else {
                await document.exitFullscreen();
            }
        } catch (e) {
            console.error("Fullscreen error:", e);
        }
    });

    document.addEventListener("fullscreenchange", updateFullscreenButton);

    // Save as PDF
    savePdf.addEventListener("click", () => {
        window.print();
    });

    // Advanced Settings
    function applyAdvancedSettings() {
        // Apply custom font
        if (customFontName) {
            readerContent.style.fontFamily = customFontName;
        } else {
            readerContent.style.fontFamily = "";
        }

        // Apply line height
        if (lineHeight) {
            articleBody.style.lineHeight = lineHeight + "em";
        } else {
            articleBody.style.lineHeight = "";
        }
    }

    // Open modal
    advSettings.addEventListener("click", () => {
        customFontInput.value = customFontName;
        lineHeightInput.value = lineHeight || "";
        advModal.style.display = "flex";
    });

    // Close modal when clicking overlay
    advModal.addEventListener("click", (e) => {
        if (e.target === advModal) {
            advModal.style.display = "none";
        }
    });

    // Line height default button
    lineHeightDefault.addEventListener("click", () => {
        lineHeightInput.value = DEFAULT_LINE_HEIGHT;
    });

    // Reset button
    advReset.addEventListener("click", () => {
        customFontInput.value = "";
        lineHeightInput.value = "";
        customFontName = "";
        lineHeight = "";
        localStorage.removeItem("articleView_customFont");
        localStorage.removeItem("articleView_lineHeight");
        applyAdvancedSettings();
        advModal.style.display = "none";
    });

    // Save button
    advSave.addEventListener("click", () => {
        customFontName = customFontInput.value.trim();
        lineHeight = lineHeightInput.value.trim();

        if (customFontName) {
            localStorage.setItem("articleView_customFont", customFontName);
        } else {
            localStorage.removeItem("articleView_customFont");
        }

        if (lineHeight) {
            localStorage.setItem("articleView_lineHeight", lineHeight);
        } else {
            localStorage.removeItem("articleView_lineHeight");
        }

        applyAdvancedSettings();
        advModal.style.display = "none";
    });

    // =========================================================================
    // TTS Playback & Sentence Highlighting
    // =========================================================================
    const TTS_RATES = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
    const BLOCK_TAGS = new Set([
        "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT",
        "FIGCAPTION", "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6",
        "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION",
        "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL"
    ]);
    const SKIP_TAGS = new Set([
        "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PRE", "IMG", "VIDEO", "AUDIO", "IFRAME"
    ]);
    const ABBREVIATIONS = /(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|No|Fig|U\.S|U\.K)\.$/i;

    let ttsSegments = [];
    let ttsPrepared = false;
    let ttsBarVisible = false;
    let ttsPlaying = false;
    let ttsCurrentIndex = 0;
    let ttsPlaybackId = 0;
    let ttsActiveElements = [];
    let ttsLang = "ko-KR";
    let ttsRate = parseFloat(localStorage.getItem("articleView_ttsRate") || "1");
    if (!TTS_RATES.includes(ttsRate)) {
        ttsRate = 1.0;
    }

    function detectArticleLang(text) {
        const hangul = (text.match(/[가-힣]/g) || []).length;
        if (hangul >= 5) return "ko-KR";
        const kana = (text.match(/[ぁ-んァ-ヶ]/g) || []).length;
        if (kana >= 5) return "ja-JP";
        const cjk = (text.match(/[一-龥]/g) || []).length;
        if (cjk >= 5) return "zh-CN";
        return "en-US";
    }

    function pickVoice(lang) {
        if (!("speechSynthesis" in window)) return null;
        const voices = window.speechSynthesis.getVoices();
        if (!voices || voices.length === 0) return null;

        const lowerLang = lang.toLowerCase();
        const prefix = lowerLang.split("-")[0];

        return (
            voices.find(v => v.lang.toLowerCase() === lowerLang && v.localService) ||
            voices.find(v => v.lang.toLowerCase() === lowerLang) ||
            voices.find(v => v.lang.toLowerCase().startsWith(prefix) && v.localService) ||
            voices.find(v => v.lang.toLowerCase().startsWith(prefix)) ||
            null
        );
    }

    function splitIntoSentenceRanges(text) {
        const ranges = [];
        const len = text.length;
        let segStart = 0;

        const pushRange = (rawStart, rawEnd) => {
            let s = rawStart;
            let e = rawEnd;
            while (s < e && /\s/.test(text[s])) s++;
            while (e > s && /\s/.test(text[e - 1])) e--;
            if (e <= s) return;
            const slice = text.slice(s, e);
            // Skip pure punctuation / symbols with no letters or numbers
            if (!/[\p{L}\p{N}]/u.test(slice)) return;

            // Break very long sentences softly so Chrome speechSynthesis never stalls
            if (slice.length > 260) {
                let offset = 0;
                while (offset < slice.length) {
                    if (slice.length - offset <= 260) {
                        ranges.push({ start: s + offset, end: e, text: slice.slice(offset).trim() });
                        break;
                    }
                    const windowStr = slice.slice(offset, offset + 220);
                    let cut = Math.max(
                        windowStr.lastIndexOf(", "),
                        windowStr.lastIndexOf("; "),
                        windowStr.lastIndexOf("，"),
                        windowStr.lastIndexOf(" ")
                    );
                    if (cut < 60) cut = 200;
                    else cut += 1;
                    const part = slice.slice(offset, offset + cut).trim();
                    if (part) {
                        ranges.push({ start: s + offset, end: s + offset + cut, text: part });
                    }
                    offset += cut;
                    while (offset < slice.length && /\s/.test(slice[offset])) offset++;
                }
                return;
            }

            ranges.push({ start: s, end: e, text: slice });
        };

        for (let i = 0; i < len; i++) {
            const ch = text[i];
            if (ch === "." || ch === "!" || ch === "?" || ch === "。" || ch === "！" || ch === "？" || ch === "…") {
                // Skip decimal numbers like 3.14
                if (ch === "." && i > 0 && i + 1 < len && /\d/.test(text[i - 1]) && /\d/.test(text[i + 1])) {
                    continue;
                }
                // Consume consecutive punctuation (e.g. "...", "?!")
                let end = i + 1;
                while (end < len && /[.!?。！？…]/.test(text[end])) {
                    end++;
                }
                // Consume closing quotes/brackets immediately following punctuation
                while (end < len && /["'”’」』)\]]/.test(text[end])) {
                    end++;
                }
                // Avoid splitting on common abbreviations
                const candidate = text.slice(segStart, end).trim();
                if (ch === "." && ABBREVIATIONS.test(candidate)) {
                    i = end - 1;
                    continue;
                }
                // For ASCII period, require whitespace or end-of-string after punctuation/quotes
                if (ch === "." && end < len && !/\s/.test(text[end])) {
                    i = end - 1;
                    continue;
                }
                pushRange(segStart, end);
                segStart = end;
                i = end - 1;
            }
        }

        if (segStart < len) {
            pushRange(segStart, len);
        }

        return ranges;
    }

    function collectTextRuns(root) {
        const runs = [];
        let currentRun = [];

        const flush = () => {
            if (currentRun.length > 0) {
                runs.push(currentRun);
                currentRun = [];
            }
        };

        const walk = (node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                if (node.nodeValue.length > 0) {
                    currentRun.push(node);
                }
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            if (SKIP_TAGS.has(node.tagName)) return;
            if (node.tagName === "BR") {
                flush();
                return;
            }
            if (BLOCK_TAGS.has(node.tagName)) {
                flush();
                for (const child of Array.from(node.childNodes)) {
                    walk(child);
                }
                flush();
                return;
            }
            for (const child of Array.from(node.childNodes)) {
                walk(child);
            }
        };

        for (const child of Array.from(root.childNodes)) {
            walk(child);
        }
        flush();

        return runs;
    }

    function wrapRunIntoSegments(run) {
        let fullText = "";
        const nodeMap = [];
        for (const node of run) {
            const start = fullText.length;
            fullText += node.nodeValue;
            nodeMap.push({ node, start, end: fullText.length });
        }

        const ranges = splitIntoSentenceRanges(fullText);
        if (ranges.length === 0) return;

        const indexedRanges = ranges.map((r) => {
            const index = ttsSegments.length;
            ttsSegments.push({ index, text: r.text, elements: [] });
            return { ...r, index };
        });

        for (const entry of nodeMap) {
            const { node, start: nodeStart, end: nodeEnd } = entry;
            if (!node.parentNode) continue;

            const overlapping = indexedRanges.filter(r => r.start < nodeEnd && r.end > nodeStart);
            if (overlapping.length === 0) continue;

            const fragment = document.createDocumentFragment();
            const text = node.nodeValue;
            let cursor = 0;

            for (const range of overlapping) {
                const localStart = Math.max(0, range.start - nodeStart);
                const localEnd = Math.min(text.length, range.end - nodeStart);
                if (localEnd <= localStart) continue;

                if (localStart > cursor) {
                    fragment.appendChild(document.createTextNode(text.slice(cursor, localStart)));
                }

                const span = document.createElement("span");
                span.className = "tts-sentence";
                span.dataset.ttsIndex = String(range.index);
                span.textContent = text.slice(localStart, localEnd);
                fragment.appendChild(span);
                ttsSegments[range.index].elements.push(span);

                cursor = localEnd;
            }

            if (cursor < text.length) {
                fragment.appendChild(document.createTextNode(text.slice(cursor)));
            }

            node.parentNode.replaceChild(fragment, node);
        }
    }

    function prepareTtsSegments() {
        if (ttsPrepared) return;
        ttsPrepared = true;
        ttsSegments = [];

        const titleRuns = collectTextRuns(articleTitle);
        for (const run of titleRuns) {
            wrapRunIntoSegments(run);
        }

        const bodyRuns = collectTextRuns(articleBody);
        for (const run of bodyRuns) {
            wrapRunIntoSegments(run);
        }

        const sampleText = ttsSegments.slice(0, 15).map(s => s.text).join(" ");
        ttsLang = detectArticleLang(sampleText);

        ttsSeek.min = "0";
        ttsSeek.max = String(Math.max(0, ttsSegments.length - 1));
        ttsSeek.value = "0";
        updateTtsUi();
    }

    function clearHighlight() {
        for (const el of ttsActiveElements) {
            el.classList.remove("tts-active");
        }
        ttsActiveElements = [];
    }

    function highlightSegment(index, shouldScroll) {
        clearHighlight();
        const seg = ttsSegments[index];
        if (!seg) return;

        for (const el of seg.elements) {
            el.classList.add("tts-active");
        }
        ttsActiveElements = seg.elements;

        if (shouldScroll && seg.elements.length > 0) {
            const firstEl = seg.elements[0];
            const rect = firstEl.getBoundingClientRect();
            const topSafe = 72;
            const bottomSafe = window.innerHeight - 96;
            if (rect.top < topSafe || rect.bottom > bottomSafe) {
                firstEl.scrollIntoView({ behavior: "smooth", block: "center" });
            }
        }
    }

    function updateTtsUi() {
        const total = ttsSegments.length;
        const current = total > 0 ? Math.min(ttsCurrentIndex, total - 1) : 0;

        ttsIconPlay.hidden = ttsPlaying;
        ttsIconPause.hidden = !ttsPlaying;
        ttsPlayPause.title = ttsPlaying ? "일시정지" : "재생";
        ttsPlayPause.setAttribute("aria-label", ttsPlaying ? "Pause" : "Play");

        ttsSeek.value = String(current);
        const progress = total > 1 ? (current / (total - 1)) * 100 : (total === 1 && ttsPlaying ? 100 : 0);
        ttsSeek.style.setProperty("--tts-progress", `${progress}%`);

        ttsCounter.textContent = total > 0 ? `${current + 1}/${total}` : "0/0";
        ttsRateBtn.textContent = `${ttsRate.toFixed(ttsRate % 1 === 0 ? 1 : 2).replace(/0$/, "")}x`;
        ttsToggle.classList.toggle("active", ttsBarVisible);
    }

    function speakSegment(index) {
        if (!("speechSynthesis" in window)) return;
        if (ttsSegments.length === 0) return;

        if (index < 0 || index >= ttsSegments.length) {
            ttsPlaybackId++;
            window.speechSynthesis.cancel();
            ttsPlaying = false;
            ttsCurrentIndex = 0;
            clearHighlight();
            updateTtsUi();
            return;
        }

        const myId = ++ttsPlaybackId;
        window.speechSynthesis.cancel();

        ttsCurrentIndex = index;
        ttsPlaying = true;
        highlightSegment(index, true);
        updateTtsUi();

        const utterance = new SpeechSynthesisUtterance(ttsSegments[index].text);
        utterance.lang = ttsLang;
        utterance.rate = ttsRate;
        const voice = pickVoice(ttsLang);
        if (voice) {
            utterance.voice = voice;
        }

        utterance.onend = () => {
            if (myId !== ttsPlaybackId) return;
            speakSegment(index + 1);
        };

        utterance.onerror = (event) => {
            if (myId !== ttsPlaybackId) return;
            if (event.error === "canceled" || event.error === "interrupted") return;
            console.error("[Article View] TTS error:", event.error);
            ttsPlaying = false;
            updateTtsUi();
        };

        window.speechSynthesis.speak(utterance);
    }

    function pauseTts() {
        ttsPlaybackId++;
        if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
        ttsPlaying = false;
        updateTtsUi();
    }

    function waitForVoices(timeoutMs = 250) {
        return new Promise((resolve) => {
            if (!("speechSynthesis" in window)) {
                resolve();
                return;
            }
            if (window.speechSynthesis.getVoices().length > 0) {
                resolve();
                return;
            }
            let settled = false;
            const done = () => {
                if (settled) return;
                settled = true;
                window.speechSynthesis.removeEventListener("voiceschanged", done);
                resolve();
            };
            window.speechSynthesis.addEventListener("voiceschanged", done);
            setTimeout(done, timeoutMs);
        });
    }

    async function autoStartTts() {
        await waitForVoices(250);
        openTtsBarAndPlay({ isAuto: true });
    }

    function openTtsBarAndPlay({ isAuto = false } = {}) {
        if (!("speechSynthesis" in window)) {
            if (!isAuto) {
                alert("이 브라우저에서는 TTS를 지원하지 않습니다.");
            }
            return;
        }
        prepareTtsSegments();
        if (ttsSegments.length === 0) return;

        localStorage.setItem("articleView_ttsAutoPlay", "true");
        ttsBarVisible = true;
        ttsBar.hidden = false;
        document.body.classList.add("tts-mode");
        speakSegment(ttsCurrentIndex);
    }

    function closeTtsBar() {
        ttsPlaybackId++;
        if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
        localStorage.setItem("articleView_ttsAutoPlay", "false");
        ttsPlaying = false;
        ttsBarVisible = false;
        ttsCurrentIndex = 0;
        clearHighlight();
        ttsBar.hidden = true;
        document.body.classList.remove("tts-mode");
        updateTtsUi();
    }

    // TTS Event Listeners
    ttsToggle.addEventListener("click", () => {
        if (!ttsBarVisible) {
            openTtsBarAndPlay();
        } else {
            closeTtsBar();
        }
    });

    ttsPlayPause.addEventListener("click", () => {
        if (ttsPlaying) {
            pauseTts();
        } else {
            speakSegment(ttsCurrentIndex);
        }
    });

    ttsSeek.addEventListener("input", () => {
        const idx = parseInt(ttsSeek.value, 10);
        if (Number.isNaN(idx)) return;
        ttsCurrentIndex = idx;
        highlightSegment(idx, false);
        updateTtsUi();
    });

    ttsSeek.addEventListener("change", () => {
        const idx = parseInt(ttsSeek.value, 10);
        if (Number.isNaN(idx)) return;
        ttsCurrentIndex = idx;
        if (ttsPlaying) {
            speakSegment(idx);
        } else {
            highlightSegment(idx, true);
            updateTtsUi();
        }
    });

    ttsRateBtn.addEventListener("click", () => {
        const idx = TTS_RATES.indexOf(ttsRate);
        ttsRate = TTS_RATES[(idx + 1) % TTS_RATES.length];
        localStorage.setItem("articleView_ttsRate", String(ttsRate));
        updateTtsUi();
        if (ttsPlaying) {
            speakSegment(ttsCurrentIndex);
        }
    });

    ttsClose.addEventListener("click", closeTtsBar);

    // Click any sentence to jump when TTS mode is open
    readerContent.addEventListener("click", (e) => {
        if (!ttsBarVisible) return;
        if (e.target.closest("a")) return;
        const selection = window.getSelection();
        if (selection && selection.toString().length > 0) return;

        const sentenceEl = e.target.closest(".tts-sentence");
        if (!sentenceEl) return;
        const idx = parseInt(sentenceEl.dataset.ttsIndex, 10);
        if (!Number.isNaN(idx)) {
            speakSegment(idx);
        }
    });

    // Ensure voices are preloaded and stop speech when window closes
    if ("speechSynthesis" in window) {
        window.speechSynthesis.getVoices();
        window.speechSynthesis.onvoiceschanged = () => {
            window.speechSynthesis.getVoices();
        };
    }

    window.addEventListener("beforeunload", () => {
        ttsPlaybackId++;
        if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    });

    // Initialize
    init();
})();
