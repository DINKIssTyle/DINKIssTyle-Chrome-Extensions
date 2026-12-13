/*
 * Sentence splitting and TTS segmenting.
 * Keeps each spoken chunk under an engine-safe character limit while preserving
 * Korean sentence boundaries and section metadata for DOM highlighting.
 */

const SENTENCE_SPLIT = /(?<=[.?!…。！？])\s+|\n+/;
const CLAUSE_SPLIT = /(?<=[,;:])\s+/;

/**
 * Split a paragraph into sentences, breaking overly long sentences at clauses or spaces.
 * @param {string} text
 * @param {number} maxLen
 * @returns {string[]}
 */
export function splitIntoChunks(text, maxLen = 180) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const rawSentences = clean.split(SENTENCE_SPLIT).map(s => s.trim()).filter(Boolean);
  const result = [];

  for (const sentence of rawSentences) {
    if (sentence.length <= maxLen) {
      // Merge short adjacent sentences if they comfortably fit together?
      // Keeping individual sentences improves pause rhythm & streaming latency.
      result.push(sentence);
      continue;
    }
    const clauses = sentence.split(CLAUSE_SPLIT).map(s => s.trim()).filter(Boolean);
    let buf = '';
    for (const clause of clauses) {
      if (clause.length > maxLen) {
        if (buf) { result.push(buf); buf = ''; }
        // Hard-split by word boundary
        const words = clause.split(/\s+/);
        let wbuf = '';
        for (const w of words) {
          if (w.length > maxLen) {
            if (wbuf) { result.push(wbuf); wbuf = ''; }
            for (let i = 0; i < w.length; i += maxLen) result.push(w.slice(i, i + maxLen));
          } else if (!wbuf) {
            wbuf = w;
          } else if (wbuf.length + 1 + w.length <= maxLen) {
            wbuf += ' ' + w;
          } else {
            result.push(wbuf);
            wbuf = w;
          }
        }
        if (wbuf) result.push(wbuf);
      } else if (!buf) {
        buf = clause;
      } else if (buf.length + 1 + clause.length <= maxLen) {
        buf += ' ' + clause;
      } else {
        result.push(buf);
        buf = clause;
      }
    }
    if (buf) result.push(buf);
  }
  return result;
}

/**
 * Turn an array of section items `{section, idx, text, pauseAfterMs?}` into flat TTS segments.
 * @param {Array<{section:string, idx?:number, text:string, pauseAfterMs?:number}>} items
 * @param {{maxLen?:number}} [opts]
 */
export function segmentItems(items, { maxLen = 180 } = {}) {
  const segments = [];
  for (const item of items) {
    const chunks = splitIntoChunks(item.text, maxLen);
    chunks.forEach((text, i) => {
      const isLast = i === chunks.length - 1;
      segments.push({
        section: item.section || 'body',
        idx: item.idx ?? -1,
        text,
        pauseAfterMs: isLast ? (item.pauseAfterMs ?? 250) : 120
      });
    });
  }
  return segments;
}

/**
 * Incremental sentence extractor for streaming LLM text.
 * Recognizes optional section markers like `[본문]`, `[본문:2]`, `[댓글:3]`, `[마무리]`.
 */
export class StreamingSegmenter {
  constructor({ maxLen = 180 } = {}) {
    this.maxLen = maxLen;
    this.buffer = '';
    this.currentSection = 'body';
    this.currentIdx = -1;
  }

  /** Push new streamed text and return any completed segments. */
  push(delta) {
    if (!delta) return [];
    this.buffer += delta;
    const out = [];
    // Extract complete lines or sentences ending in punctuation + space/newline
    while (true) {
      const match = this.buffer.match(/^([\s\S]*?(?:[.?!…。！？](?=\s|$)|\n))/);
      if (!match) {
        if (this.buffer.length >= this.maxLen) {
          const cut = this.buffer.lastIndexOf(' ', this.maxLen);
          const pos = cut > 40 ? cut : this.maxLen;
          const piece = this.buffer.slice(0, pos);
          this.buffer = this.buffer.slice(pos).trimStart();
          out.push(...this._parsePiece(piece));
          continue;
        }
        break;
      }
      const piece = match[1];
      this.buffer = this.buffer.slice(piece.length);
      out.push(...this._parsePiece(piece));
    }
    return out;
  }

  /** Flush any remaining buffered text at end of stream. */
  flush() {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (!rest) return [];
    return this._parsePiece(rest);
  }

  _parsePiece(raw) {
    let text = raw.replace(/\r/g, '').trim();
    if (!text) return [];
    // Parse leading section tag(s) like [제목], [본문], [본문:2], [댓글:0], [댓글], [마무리]
    const tagRe = /^\[(제목|본문|댓글|마무리)(?::(\d+))?\]\s*/;
    let m;
    while ((m = text.match(tagRe))) {
      const kind = m[1];
      const num = m[2] !== undefined ? Number(m[2]) : -1;
      if (kind === '제목') { this.currentSection = 'title'; this.currentIdx = -1; }
      else if (kind === '본문') { this.currentSection = 'body'; this.currentIdx = num; }
      else if (kind === '댓글') { this.currentSection = 'comment'; this.currentIdx = num; }
      else if (kind === '마무리') { this.currentSection = 'outro'; this.currentIdx = -1; }
      text = text.slice(m[0].length).trim();
    }
    // Strip markdown bold/headers if LLM emits them despite instructions
    text = text.replace(/^#+\s*/, '').replace(/\*\*(.*?)\*\*/g, '$1').trim();
    if (!text) return [];
    return splitIntoChunks(text, this.maxLen).map(chunk => ({
      section: this.currentSection,
      idx: this.currentIdx,
      text: chunk,
      pauseAfterMs: 220
    }));
  }
}
