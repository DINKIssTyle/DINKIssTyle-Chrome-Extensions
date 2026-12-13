/*
 * Rule-based Korean TTS text normalization.
 * Turns web/community posts (URLs, laughs, emojis, numbers/units, IT acronyms) into
 * natural spoken Korean. Set `skipNumbers: true` for engines with built-in G2P/TN (e.g. Phonon).
 */

const ACRONYMS = {
  AI: '에이아이', API: '에이피아이', CPU: '씨피유', GPU: '지피유', NPU: '엔피유',
  RAM: '램', SSD: '에스에스디', HDD: '에이치디디', NAS: '나스', VPN: '브이피엔',
  URL: '유알엘', HTTP: '에이치티티피', HTTPS: '에이치티티피에스', HTML: '에이치티엠엘',
  CSS: '씨에스에스', JS: '제이에스', OS: '오에스', PC: '피씨', UI: '유아이', UX: '유엑스',
  SNS: '에스엔에스', TTS: '티티에스', LLM: '엘엘엠', WASM: '와즘', USB: '유에스비',
  HDMI: '에이치디엠아이', LED: '엘이디', OLED: '올레드', LCD: '엘씨디', QLED: '큐엘이디',
  IOT: '아이오티', IoT: '아이오티', DR: '디알', IT: '아이티', EV: '이브이',
  CEO: '씨이오', CFO: '씨에프오', CTO: '씨티오', PR: '피알', QA: '큐에이',
  FAQ: '에프에이큐', PDF: '피디에프', PNG: '피엔지', JPG: '제이피지', GIF: '지아이에프',
  MP3: '엠피쓰리', MP4: '엠피포', WiFi: '와이파이', WIFI: '와이파이', LTE: '엘티이',
  '5G': '파이브지', iOS: '아이오에스', macOS: '맥오에스', iPadOS: '아이패드오에스',
  HF: '허깅페이스', GPT: '지피티', KTX: '케이티엑스', SRT: '에스알티',
  KB: '케이비', MB: '엠비', GB: '기가', TB: '테라'
};

const DOMAIN_LABELS = [
  [/youtube\.com|youtu\.be/i, '유튜브 링크'],
  [/naver\.com/i, '네이버 링크'],
  [/daum\.net|kakao\.com/i, '카카오 링크'],
  [/damoang\.net/i, '다모앙 링크'],
  [/github\.com/i, '깃허브 링크'],
  [/x\.com|twitter\.com/i, '엑스 링크'],
  [/instagram\.com/i, '인스타그램 링크'],
  [/clien\.net/i, '클리앙 링크'],
  [/reddit\.com/i, '레딧 링크'],
  [/wikipedia\.org/i, '위키백과 링크']
];

const UNIT_MAP = {
  GB: '기가바이트', MB: '메가바이트', KB: '킬로바이트', TB: '테라바이트',
  GHz: '기가헤르츠', MHz: '메가헤르츠', Hz: '헤르츠',
  km: '킬로미터', cm: '센티미터', mm: '밀리미터', m: '미터',
  kg: '킬로그램', mg: '밀리그램', g: '그램',
  mL: '밀리리터', ml: '밀리리터', L: '리터',
  kcal: '킬로칼로리', Wh: '와트시', kWh: '킬로와트시', mAh: '밀리암페어시', W: '와트', V: '볼트',
  '%': '퍼센트', '℃': '도', '°C': '도', '°': '도',
  '$': '달러', '€': '유로', '¥': '엔'
};

const DIGITS_SINO = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const SMALL_UNITS = ['', '십', '백', '천'];
const BIG_UNITS = ['', '만', '억', '조'];

/** Convert a non-negative integer (< 10^16) to Sino-Korean reading. */
export function numberToKorean(n) {
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return '영';
  let str = String(Math.floor(Math.abs(n)));
  if (str.length > 16) return str;
  const groups = [];
  while (str.length > 0) {
    groups.unshift(str.slice(-4));
    str = str.slice(0, -4);
  }
  const parts = [];
  groups.forEach((grp, idx) => {
    const bigIdx = groups.length - 1 - idx;
    const val = parseInt(grp, 10);
    if (!val) return;
    let out = '';
    const digits = grp.padStart(4, '0');
    for (let i = 0; i < 4; i++) {
      const d = Number(digits[i]);
      if (!d) continue;
      const u = 3 - i;
      if (d === 1 && u > 0) out += SMALL_UNITS[u];
      else out += DIGITS_SINO[d] + SMALL_UNITS[u];
    }
    if (bigIdx > 0 && out === '일' && bigIdx === 1 && parts.length === 0) {
      parts.push(BIG_UNITS[bigIdx]);
    } else {
      parts.push(out + BIG_UNITS[bigIdx]);
    }
  });
  return (n < 0 ? '마이너스 ' : '') + parts.join(' ').trim();
}

const NATIVE_ONES = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
const NATIVE_TENS = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔'];

/** Spell out ordinal counters even for engines that normalize other numbers themselves. */
export function normalizeOrdinals(text) {
  return String(text || '').replace(/(?<![\d.,+\-])(\d+(?:,\d{3})*)\s*번째/g, (match, digits) => {
    const n = Number(digits.replace(/,/g, ''));
    if (!Number.isSafeInteger(n) || n < 1 || n >= 1e16) return match;
    if (n === 1) return '첫 번째';
    const rest = n % 100;
    const prefix = n >= 100 ? numberToKorean(n - rest) : '';
    const tens = Math.floor(rest / 10);
    const ones = rest % 10;
    const native = rest === 20 ? '스무' : NATIVE_TENS[tens] + NATIVE_ONES[ones];
    return `${prefix}${native} 번째`;
  });
}

function readDecimal(numStr) {
  const clean = numStr.replace(/,/g, '');
  const [intPart, decPart] = clean.split('.');
  const intRead = numberToKorean(Number(intPart));
  if (!decPart) return intRead;
  const decRead = decPart.split('').map(d => (d === '0' ? '영' : DIGITS_SINO[Number(d)])).join('');
  return `${intRead} 점 ${decRead}`;
}

function replaceUrls(text) {
  return text.replace(/https?:\/\/[^\s<>"')\]}]+/gi, url => {
    for (const [re, label] of DOMAIN_LABELS) {
      if (re.test(url)) return ` ${label} `;
    }
    return ' 링크 ';
  });
}

function replaceEmails(text) {
  return text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '이메일 주소');
}

const HANGUL_JAMO_RE = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uD7B0-\uD7FF]+/g;

/** Remove standalone Hangul Jamo expressions (e.g. ㅎㄷㄷ, ㅋㅋㅋ, ㅠㅠ, ㅇㅇ) while keeping normal syllables (가-힣). */
export function stripHangulJamo(text) {
  return String(text || '').normalize('NFC').replace(HANGUL_JAMO_RE, ' ');
}

/**
 * Strictly sanitize text for Phonon TTS:
 * - normalizes Unicode punctuation variants to basic ASCII punctuation (.,?!)
 * - keeps only speakable characters (가-힣, A-Za-z, 0-9, whitespace) and basic punctuation (.,?!)
 * - strips all other special characters, symbols, emojis, and standalone Hangul Jamo
 * - returns '' if no speakable character remains
 */
export function sanitizeForPhonon(text) {
  let s = String(text || '').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g, '');
  if (!s.trim()) return '';
  s = s
    .replace(/[。｡…⋯‥]/g, '.')
    .replace(/[，、､]/g, ',')
    .replace(/？/g, '?')
    .replace(/！/g, '!');
  s = s.replace(/[^가-힣A-Za-z0-9\s.,?!]/g, ' ');
  s = s
    .replace(/\.{2,}/g, '.')
    .replace(/,{2,}/g, ',')
    .replace(/\?{2,}/g, '?')
    .replace(/!{2,}/g, '!')
    .replace(/\s+([.,?!])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[.,?!]+\s*/, '')
    .trim();
  return /[가-힣A-Za-z0-9]/.test(s) ? s : '';
}

function replaceEmoticonsAndNoise(text) {
  let s = text.normalize('NFC');
  // Remove emojis and dingbats while keeping Hangul, Latin, numbers, basic punctuation
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu, ' ');
  // Text emoticons like @.@, ^.^, ^_^, T_T, ;_;, o_o
  s = s.replace(/(?:[@^><oO0*T;][._\-~^][@^><oO0*T;])/g, ' ');
  // Standalone Hangul Jamo expressions (e.g. ㅎㄷㄷ, ㅋㅋㅋ, ㅠㅠ, ㄷㄷ, ㅇㅇ, ㄴㄴ, ㄱㄱ, ㅉㅉ)
  s = stripHangulJamo(s);
  // Decorative divider lines (e.g. ====, ----, ____, ****, ####)
  s = s.replace(/[=\-_*~#]{3,}/g, ' ');
  s = s.replace(/[~～]{2,}/g, '~');
  s = s.replace(/!{2,}/g, '!');
  s = s.replace(/\?{2,}/g, '?');
  s = s.replace(/\.{3,}/g, '…');
  // Collapse 4+ repeated identical chars (e.g. "아아아아아" -> "아아")
  s = s.replace(/(.)\1{3,}/gu, '$1$1');
  // Strip noisy decorative brackets/symbols
  s = s.replace(/[★☆■□◆◇●○▲△▼▽▶▷◀◁※†‡•·♥♡♠♣♦♪♫♬]/g, ' ');
  return s;
}

function replaceNumbersAndUnits(text) {
  let s = text;
  // Currency prefix: $12.5 -> 12.5달러
  s = s.replace(/\$\s*(\d[\d,]*(?:\.\d+)?)/g, (_, n) => `${readDecimal(n)} 달러`);
  // Time like 12:30 -> 12시 30분
  s = s.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => {
    const hh = Number(h), mm = Number(m);
    if (hh > 24 || mm > 59) return `${h}:${m}`;
    return mm === 0 ? `${numberToKorean(hh)}시` : `${numberToKorean(hh)}시 ${numberToKorean(mm)}분`;
  });
  // Numbers followed by known unit
  const unitKeys = Object.keys(UNIT_MAP).sort((a, b) => b.length - a.length)
    .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const unitRe = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(${unitKeys})(?![A-Za-z])`, 'g');
  s = s.replace(unitRe, (_, num, unit) => `${readDecimal(num)} ${UNIT_MAP[unit]}`);
  // Comma-separated numbers with Korean counters (원, 개, 명, 년, 월, 일, 회, 번, 세, 층, 배, 위)
  s = s.replace(/(\d{1,3}(?:,\d{3})+)(원|개|명|회|번|대|건|만|억)?/g, (_, num, suffix = '') =>
    `${readDecimal(num)}${suffix ? ' ' + suffix : ''}`);
  return s;
}

function replaceAcronyms(text) {
  const keys = Object.keys(ACRONYMS).sort((a, b) => b.length - a.length)
    .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(?<![A-Za-z0-9])(${keys})(?![A-Za-z0-9])`, 'g');
  return text.replace(re, m => ACRONYMS[m] || m);
}

/**
 * Normalize a text string for Korean TTS.
 * @param {string} input
 * @param {{skipNumbers?:boolean, skipAcronyms?:boolean}} [opts]
 */
export function normalizeText(input, opts = {}) {
  let s = String(input || '').replace(/[\u200b-\u200d\ufeff]/g, '');
  if (!s.trim()) return '';
  s = replaceUrls(s);
  s = replaceEmails(s);
  s = normalizeOrdinals(s);
  s = replaceEmoticonsAndNoise(s);
  if (!opts.skipNumbers) s = replaceNumbersAndUnits(s);
  if (!opts.skipAcronyms) s = replaceAcronyms(s);
  // Remove dangling ~ at end of sentences
  s = s.replace(/~+(?=\s|$|[.?!])/g, '');
  s = s.replace(/\s+([.,?!])/g, '$1');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/** Clean a nickname so it sounds natural before "님". */
export function normalizeNickname(name) {
  let s = String(name || '').replace(/[\u200b-\u200d\ufeff]/g, '');
  s = s.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  s = stripHangulJamo(s);
  s = s.replace(/[_\-.]+/g, ' ');
  s = s.replace(/[^\p{L}\p{N}\s]/gu, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s || '익명';
}

/** Describe a non-text post block for TTS. */
export function describeBlock(block, opts = {}) {
  if (!block) return '';
  switch (block.type) {
    case 'text': return normalizeText(block.text, opts);
    case 'quote': {
      const q = normalizeText(block.text, opts);
      return q ? `인용문입니다. ${q}` : '';
    }
    case 'image': {
      const alt = normalizeText(block.text, opts);
      return alt ? `사진, ${alt}.` : '사진이 첨부되어 있습니다.';
    }
    case 'code': return '코드 블록이 포함되어 있습니다.';
    case 'embed': return '외부 미디어가 포함되어 있습니다.';
    default: return normalizeText(block.text, opts);
  }
}

export function normalizePost(post, opts = {}) {
  const blocks = (post.blocks || []).map((b, idx) => ({
    idx,
    type: b.type,
    text: describeBlock(b, opts)
  })).filter(b => b.text);
  const comments = (post.comments || []).map((c, i) => ({
    idx: c.index ?? i,
    id: c.id || '',
    author: normalizeNickname(c.author),
    isPostAuthor: c.isPostAuthor === true || (c.isPostAuthor === undefined &&
      Boolean(String(post.author || '').trim()) && String(c.author || '').trim() === String(post.author).trim()),
    depth: c.depth || 0,
    text: normalizeText(c.text, opts) || (c.hasImage ? '이미지만 있는 댓글입니다.' : '')
  })).filter(c => c.text);
  return {
    id: post.id || '',
    url: post.url || '',
    board: post.board || '게시판',
    title: normalizeText(post.title, opts) || '제목 없음',
    author: normalizeNickname(post.author),
    date: post.date || '',
    blocks,
    commentsDeclared: post.commentsDeclared || comments.length,
    comments
  };
}
