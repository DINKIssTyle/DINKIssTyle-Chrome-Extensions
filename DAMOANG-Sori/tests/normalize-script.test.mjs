import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeText,
  normalizeNickname,
  numberToKorean,
  normalizePost,
  normalizeOrdinals,
  stripHangulJamo,
  sanitizeForPhonon,
  koreanNativeDeterminer,
  koreanSinoNumber,
  applyPronunciationDict,
  convertKoreanTime,
  convertKoreanCounters
} from '../lib/normalize.js';
import { TTSManager } from '../lib/tts/index.js';
import { PhononTTSEngine } from '../lib/tts/engine-phonon.js';
import { splitIntoChunks, StreamingSegmenter } from '../lib/segmenter.js';
import { buildTemplateScript, buildLLMMessages, buildIntroSegment } from '../lib/script-builder.js';

const presets = JSON.parse(fs.readFileSync(new URL('../shared/presets.json', import.meta.url), 'utf8')).presets;

test('numberToKorean basic values', () => {
  assert.equal(numberToKorean(0), '영');
  assert.equal(numberToKorean(15), '십오');
  assert.equal(numberToKorean(1500), '천오백');
  assert.equal(numberToKorean(12345), '만 이천삼백사십오');
});

test('normalizeText handles URLs, laughs, emojis, units, acronyms', () => {
  assert.match(normalizeText('참고: https://youtu.be/abc123 보세요'), /유튜브 링크/);
  assert.equal(normalizeText('ㅋㅋㅋㅋ 진짜 웃겨요 ㅠㅠ 😀 @.@'), '진짜 웃겨요');
  assert.match(normalizeText('용량 3.5GB, 가격 1,500원, 온도 24℃'), /삼 점 오 기가바이트.*천오백 원.*이십사 도/);
  assert.match(normalizeText('GPU와 IoT로 DR 구성'), /지피유.*아이오티.*디알/);
  // skipNumbers option for Phonon
  assert.match(normalizeText('3.5GB 1,500원', { skipNumbers: true }), /3\.5GB 1,500원/);
});

test('normalizeNickname cleans symbols', () => {
  assert.equal(normalizeNickname('힘을내요_Mr.Kim'), '힘을내요 Mr Kim');
  assert.equal(normalizeNickname('🔥🔥'), '익명');
});

test('splitIntoChunks respects maxLen and sentence boundaries', () => {
  const long = '첫 번째 문장입니다. 두 번째 문장입니다. ' + '아주 긴 문장 '.repeat(30);
  const chunks = splitIntoChunks(long, 60);
  assert.ok(chunks.length >= 4);
  assert.ok(chunks.every(c => c.length <= 60));
  assert.equal(chunks[0], '첫 번째 문장입니다.');
});

test('StreamingSegmenter parses section tags incrementally', () => {
  const seg = new StreamingSegmenter({ maxLen: 100 });
  const a = seg.push('[본문:1] 첫 문장입');
  assert.equal(a.length, 0);
  const b = seg.push('니다. [댓글:0] 좋은 글이네요! ');
  assert.equal(b.length, 2);
  assert.equal(b[0].section, 'body');
  assert.equal(b[0].idx, 1);
  assert.equal(b[0].text, '첫 문장입니다.');
  assert.equal(b[1].section, 'comment');
  assert.equal(b[1].idx, 0);
  const c = seg.push('마지막 문장');
  assert.equal(c.length, 0);
  const d = seg.flush();
  assert.equal(d.length, 1);
  assert.equal(d[0].text, '마지막 문장');
});

test('buildTemplateScript collapses image runs and formats comments', () => {
  const raw = {
    id: '1', board: '자유게시판', title: '테스트 글', author: '헤스티아',
    blocks: [
      { type: 'image', text: '' },
      { type: 'image', text: '' },
      { type: 'text', text: 'DR 테스트 완료했습니다.' }
    ],
    commentsDeclared: 2,
    comments: [
      { index: 0, author: '심이', depth: 0, text: '좋네요~~~' },
      { index: 1, author: '헤스티아', depth: 1, text: '감사합니다 ㅋㅋ' }
    ]
  };
  const { segments } = buildTemplateScript(raw, { postNumber: 1 });
  assert.match(segments[0].text, /자유게시판, 첫 번째 글입니다.*헤스티아님/);
  assert.ok(segments.some(s => s.text.includes('사진 2장')));
  assert.ok(segments.some(s => s.section === 'comment' && s.text.includes('작성자의 답글입니다')));
});

test('buildLLMMessages applies preset and prompt-injection guardrail', () => {
  const preset = presets.find(p => p.id === 'news');
  const { messages } = buildLLMMessages(
    { board: '새소식', title: '신제품 출시', author: '기자', blocks: [{ type: 'text', text: '내용입니다.' }], comments: [] },
    preset
  );
  assert.equal(messages.length, 2);
  assert.match(messages[0].content, /데이터로만 취급/);
  assert.match(messages[0].content, /아나운서/);
  assert.equal(JSON.parse(messages[1].content).title, '신제품 출시');
});


test('ordinal counters use native Korean readings, including the broadcast intro', () => {
  for (const [n, spoken] of [
    [1, '첫'], [2, '두'], [3, '세'], [4, '네'], [6, '여섯'],
    [10, '열'], [11, '열한'], [12, '열두'], [20, '스무'],
    [21, '스물한'], [26, '스물여섯'], [30, '서른'], [99, '아흔아홉'],
    [100, '백'], [106, '백여섯'], [120, '백스무'], [500, '오백']
  ]) {
    assert.equal(normalizeText(`${n}번째 글입니다.`), `${spoken} 번째 글입니다.`);
    assert.equal(normalizeText(`${n} 번째`, { skipNumbers: true }), `${spoken} 번째`);
  }
  assert.equal(normalizeOrdinals('1,006번째'), '천여섯 번째');
  assert.equal(normalizeOrdinals('3.6번째 -6번째 0번째'), '3.6번째 -6번째 0번째');
  assert.equal(normalizeOrdinals('여섯 번째입니다.'), '여섯 번째입니다.');
  const raw = { board: '자유게시판', title: '6번째 도전', author: '작성자', blocks: [], comments: [] };
  for (const skipNumbers of [false, true]) {
    const built = buildTemplateScript(raw, { postNumber: 6, skipNumbers });
    assert.match(built.segments[0].text, /여섯 번째 글입니다/);
    assert.match(built.segments[0].text, /여섯 번째 도전/);
  }
  assert.match(buildIntroSegment(normalizePost(raw), 6).text, /여섯 번째 글입니다/);
});


test('all TTS engines receive normalized ordinals from generated or LLM scripts', async () => {
  const tts = new TTSManager();
  const calls = [];
  for (const id of ['chrome', 'os', 'phonon']) {
    tts.engines[id].speak = async text => { calls.push(text); };
    await tts.speak('6번째 글입니다. 12번째 댓글입니다.', { ttsEngine: id });
  }
  assert.deepEqual(calls, Array(3).fill('여섯 번째 글입니다. 열두 번째 댓글입니다.'));
});


test('post-author comments use the author role in templates and LLM input', () => {
  const raw = { board: '자유게시판', title: '제목', author: '원글닉네임', blocks: [], comments: [
    { author: '원글닉네임', isPostAuthor: true, depth: 0, text: '감사합니다.' },
    { author: '원글닉네임', isPostAuthor: true, depth: 1, text: '답변입니다.' },
    { author: '방문자', isPostAuthor: false, depth: 0, text: '잘 읽었습니다.' },
    { author: '원글닉네임', isPostAuthor: false, depth: 0, text: '동명 사용자입니다.' }
  ] };
  const { segments } = buildTemplateScript(raw);
  assert.ok(segments.some(s => s.text === '작성자의 댓글입니다. 감사합니다.'));
  assert.ok(segments.some(s => s.text === '작성자의 답글입니다. 답변입니다.'));
  assert.ok(segments.some(s => s.text === '방문자님. 잘 읽었습니다.'));
  assert.ok(segments.some(s => s.text === '원글닉네임님. 동명 사용자입니다.'));
  const { messages } = buildLLMMessages(raw, presets.find(p => p.id === 'news'));
  const payload = JSON.parse(messages[1].content);
  assert.equal(payload.comments[0].author, '작성자');
  assert.equal(payload.comments[1].isPostAuthor, true);
  assert.equal(payload.comments[2].author, '방문자');
});

test('standalone Hangul Jamo expressions are stripped while preserving Hangul syllables', () => {
  assert.equal(normalizeText('ㅎㄷㄷ 진짜 대박이네요 ㅋㅋㅋ ㅠㅠ ㅜㅜ ㄷㄷ ㅇㅇ ㄴㄴ ㄱㄱ ㅉㅉ'), '진짜 대박이네요');
  assert.equal(normalizeText('헐 ㅂㄷㅂㄷ ㄱㅅ'), '헐');
  assert.equal(normalizeText('ㅎㄷㄷ'), '');
  // NFD-decomposed Hangul syllables must be preserved after NFC normalization
  const nfd = '한글은 그대로'.normalize('NFD');
  assert.equal(stripHangulJamo(`${nfd} ㅎㄷㄷ`).trim(), '한글은 그대로');
  assert.equal(normalizeNickname('ㅇㅇ'), '익명');
  assert.equal(normalizeNickname('다모앙ㅋㅋ'), '다모앙');
});

test('all TTS engines strip standalone Hangul Jamo even from LLM output', async () => {
  const tts = new TTSManager();
  const calls = [];
  for (const id of ['chrome', 'os', 'phonon']) {
    tts.engines[id].speak = async text => { calls.push(text); };
    await tts.speak('ㅎㄷㄷ 정말 놀랍네요 ㅋㅋㅋ', { ttsEngine: id });
  }
  assert.deepEqual(calls, Array(3).fill('정말 놀랍네요'));

  // Jamo-only text is skipped without calling engine.speak
  calls.length = 0;
  await tts.speak('ㅎㄷㄷ ㅋㅋㅋ ㅠㅠ', { ttsEngine: 'chrome' });
  assert.deepEqual(calls, []);
});

test('sanitizeForPhonon preserves speech and basic punctuation while stripping special characters', () => {
  assert.equal(
    sanitizeForPhonon('★☆ [속보] "대박" ㅎㄷㄷ… 정말?! (테스트 #1) @user / 50% +100~'),
    '속보 대박. 정말?! 테스트 1 user 50 100'
  );
  assert.equal(
    sanitizeForPhonon('안녕하세요。 오늘， 기분이 좋나요？ 네！ 3.5GB, 1,500원.'),
    '안녕하세요. 오늘, 기분이 좋나요? 네! 3.5GB, 1,500원.'
  );
  assert.equal(sanitizeForPhonon('안녕.... 진짜??? 와!!!'), '안녕. 진짜? 와!');
  assert.equal(sanitizeForPhonon('=== --- *** ♥▶■ @#$%^&*()[]{}<>~`\'"\\/-'), '');
  assert.equal(sanitizeForPhonon('... ??? !!! , ,'), '');
  assert.equal(sanitizeForPhonon('ㅎㄷㄷ ㅋㅋㅋ ㅠㅠ'), '');
});

test('PhononTTSEngine skips synthesis when sanitized text has nothing speakable and passes clean text', async () => {
  const engine = new PhononTTSEngine();
  let unlockCalls = 0;
  let prepareCalls = 0;
  const streamed = [];
  engine.unlock = async () => { unlockCalls++; };
  engine.prepare = async () => { prepareCalls++; };
  engine.audio = { currentTime: 0 };
  engine.gain = { gain: { value: 1 } };
  engine.instance = {
    stream(text) {
      streamed.push(text);
      return {
        sampleRate: 24000,
        done: Promise.resolve(),
        cancel() {},
        async *[Symbol.asyncIterator]() {}
      };
    }
  };

  // Symbol-only and jamo-only inputs should return immediately without touching audio/model/stream
  await engine.speak('★★★ --- []() @#$%');
  await engine.speak('ㅎㄷㄷ ㅋㅋㅋ ㅠㅠ');
  assert.equal(unlockCalls, 0);
  assert.equal(prepareCalls, 0);
  assert.deepEqual(streamed, []);

  // Mixed text should be sanitized before streaming
  await engine.speak('★ [공지] ㅎㄷㄷ 안녕하세요… 잘 들리나요？ (네!)');
  assert.equal(unlockCalls, 1);
  assert.equal(prepareCalls, 1);
  assert.deepEqual(streamed, ['공지 안녕하세요. 잘 들리나요? 네!']);

  // Korean time & counter rules apply before Phonon streaming
  await engine.speak('오후 3:40에 3명이 커피 2잔을 4시간 동안 마셨어요. 비율은 16:9');
  assert.equal(
    streamed[1],
    '오후 세 시 사십 분에 세 명이 커피 두 잔을 네 시간 동안 마셨어요. 비율은 16 9'
  );
});

test('Phonon TTS Korean number tables (native determiner 1..99 & sino 0..59)', () => {
  assert.equal(koreanNativeDeterminer(1), '한');
  assert.equal(koreanNativeDeterminer(2), '두');
  assert.equal(koreanNativeDeterminer(3), '세');
  assert.equal(koreanNativeDeterminer(4), '네');
  assert.equal(koreanNativeDeterminer(12), '열두');
  assert.equal(koreanNativeDeterminer(20), '스무');
  assert.equal(koreanNativeDeterminer(21), '스물한');
  assert.equal(koreanNativeDeterminer(29), '스물아홉');
  assert.equal(koreanNativeDeterminer(34), '서른네');
  assert.equal(koreanNativeDeterminer(99), '아흔아홉');

  assert.equal(koreanSinoNumber(0), '영');
  assert.equal(koreanSinoNumber(5), '오');
  assert.equal(koreanSinoNumber(10), '십');
  assert.equal(koreanSinoNumber(13), '십삼');
  assert.equal(koreanSinoNumber(15), '십오');
  assert.equal(koreanSinoNumber(23), '이십삼');
  assert.equal(koreanSinoNumber(40), '사십');
  assert.equal(koreanSinoNumber(59), '오십구');
});

test('Phonon TTS preprocessing regression suite (time, counters, special chars, pipeline order)', () => {
  // 1. 1~4 determiners + 시간 priority over 시
  assert.equal(
    sanitizeForPhonon('3명이 커피 2잔과 케이크 1조각을 4시간 동안'),
    '세 명이 커피 두 잔과 케이크 한 조각을 네 시간 동안'
  );
  // 2. 20 -> 스무 vs 21 -> 스물한
  assert.equal(
    sanitizeForPhonon('20살 21명 34개'),
    '스무 살 스물한 명 서른네 개'
  );
  // 3. Decimals, >= 100, Sino units, 시 exceptions (>12 and 시대)
  assert.equal(
    sanitizeForPhonon('3.5개, 100명, 3000원, 15시, 3시대'),
    '3.5개, 100명, 3000원, 15시, 3시대'
  );
  // 4. 12/24-hour time, 00 minute omission, seconds
  assert.equal(
    sanitizeForPhonon('오후 3:40에 만나서 09:05, 12:00, 15:30, 3:40:15'),
    '오후 세 시 사십 분에 만나서 아홉 시 오 분, 열두 시, 십오 시 삼십 분, 세 시 사십 분 십오 초'
  );
  // 5. Ratio / score with 1-digit minute must not be misread as time
  assert.equal(
    sanitizeForPhonon('비율은 16:9, 스코어 3:2'),
    '비율은 16 9, 스코어 3 2'
  );
  assert.equal(
    sanitizeForPhonon('비율은 16:9, 스코어 3:2', { silenceSpecialChars: false }),
    '비율은 16:9, 스코어 3:2'
  );

  // Additional time edge cases: 0:00, 00:05, 3:40:00, 1:100, colon chain
  assert.equal(convertKoreanTime('0:00 00:05 23:59 3:40:00'), '영 시 영 시 오 분 이십삼 시 오십구 분 세 시 사십 분');
  assert.equal(convertKoreanTime('1:100 12:34:56:78 24:00 12:60'), '1:100 12:34:56:78 24:00 12:60');

  // Additional counter edge cases: space before unit, 1시..12시 vs 13시, 시대
  assert.equal(convertKoreanCounters('1시 12시 13시 12시대 4 시간'), '한 시 열두 시 13시 12시대 네 시간');

  // Pipeline order: user pronunciation dict runs first (descending key length) before jamo/symbol silencing
  const dict = {
    'ㅎ': '하',
    'ㅎㄷ': '후덜',
    'ㅎㄷㄷ': '후덜덜',
    'km/h': '킬로미터 퍼 아워',
    '^^': '웃음'
  };
  assert.equal(
    applyPronunciationDict('ㅎㄷㄷ ㅎㄷ ㅎ 80km/h ^^', dict),
    '후덜덜 후덜 하 80킬로미터 퍼 아워 웃음'
  );
  assert.equal(
    sanitizeForPhonon('ㅎㄷㄷ 시속 80km/h ^^ 오후 3:40에 3명!', { pronunciationDict: dict }),
    '후덜덜 시속 80킬로미터 퍼 아워 웃음 오후 세 시 사십 분에 세 명!'
  );
});
