// Split displayed chapter verses into clean sentences with exact UTF-16 ranges in displayText.
// Handles Japanese (「…」/『…』), Chinese, and English punctuation without altering source text.

const OPEN_QUOTES = new Map([
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['（', '）'],
  ['(', ')'],
]);
const CLOSE_QUOTES = new Set(['」', '』', '”', '’', '）', ')', '】', '》', '〕', '"']);
const STRONG_ENDERS = new Set(['。', '！', '？', '!', '?']);
const WHITESPACE = /[\s\u3000]/;

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function safeUtf16SliceEnd(text, start, approxLen) {
  let end = Math.min(text.length, start + Math.max(1, approxLen));
  if (end > start && end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
    end += 1;
  }
  return Math.min(text.length, end);
}

function splitVerseBody(displayText, bodyStart, bodyEnd) {
  const ranges = [];
  let segStart = bodyStart;
  const quoteStack = [];

  function pushSegment(rawStart, rawEnd) {
    let s = rawStart;
    let e = rawEnd;
    while (s < e && WHITESPACE.test(displayText[s])) s++;
    while (e > s && WHITESPACE.test(displayText[e - 1])) e--;
    if (e > s) {
      ranges.push({ start_utf16: s, end_utf16: e, text: displayText.slice(s, e) });
    }
  }

  let i = bodyStart;
  while (i < bodyEnd) {
    const ch = displayText[i];

    if (ch === '\n' || ch === '\r') {
      pushSegment(segStart, i);
      while (i < bodyEnd && (displayText[i] === '\n' || displayText[i] === '\r')) i++;
      segStart = i;
      quoteStack.length = 0;
      continue;
    }

    if (OPEN_QUOTES.has(ch)) {
      quoteStack.push(OPEN_QUOTES.get(ch));
      i++;
      continue;
    }

    if (quoteStack.length > 0 && ch === quoteStack[quoteStack.length - 1]) {
      quoteStack.pop();
      // If a quote just closed right after a sentence ender and next char starts a new sentence/newline/end, split here.
      const prev = i > bodyStart ? displayText[i - 1] : '';
      const next = i + 1 < bodyEnd ? displayText[i + 1] : '';
      const endedInsideQuote = STRONG_ENDERS.has(prev) || prev === '…' || prev === '.';
      const standaloneBoundary = !next || WHITESPACE.test(next) || next === '「' || next === '『' || next === '“';
      if (quoteStack.length === 0 && endedInsideQuote && standaloneBoundary) {
        pushSegment(segStart, i + 1);
        segStart = i + 1;
      }
      i++;
      continue;
    }

    // Only split on sentence terminators outside nested quotes
    if (quoteStack.length === 0) {
      const isStrong = STRONG_ENDERS.has(ch);
      const isEllipsis = ch === '…' && displayText[i + 1] !== '…' && (i + 1 >= bodyEnd || WHITESPACE.test(displayText[i + 1]) || displayText[i + 1] === '「' || displayText[i + 1] === '『');
      const isAsciiPeriod = ch === '.' && (i + 1 >= bodyEnd || WHITESPACE.test(displayText[i + 1]) || CLOSE_QUOTES.has(displayText[i + 1]))
        && !(i > bodyStart && /[0-9]/.test(displayText[i - 1]) && i + 1 < bodyEnd && /[0-9]/.test(displayText[i + 1]));

      if (isStrong || isEllipsis || isAsciiPeriod) {
        let end = i + 1;
        while (end < bodyEnd && (STRONG_ENDERS.has(displayText[end]) || displayText[end] === '…')) end++;
        while (end < bodyEnd && CLOSE_QUOTES.has(displayText[end])) end++;
        pushSegment(segStart, end);
        segStart = end;
        i = end;
        continue;
      }
    }

    i++;
  }

  if (segStart < bodyEnd) {
    pushSegment(segStart, bodyEnd);
  }
  return ranges;
}

/**
 * Extract selectable sentences from a displayed chapter (`{ text, verses }`).
 * Skips chapter headings (`verse === 0`) and leading `[N]` verse markers.
 */
export function extractDisplaySentences(chapterDisplay) {
  if (!chapterDisplay || typeof chapterDisplay.text !== 'string' || !Array.isArray(chapterDisplay.verses)) {
    return [];
  }
  const text = chapterDisplay.text;
  const sentences = [];

  for (const verse of chapterDisplay.verses) {
    if (!verse || verse.verse <= 0) continue;
    const rawSlice = text.slice(verse.start_utf16, verse.end_utf16);
    const badgeMatch = rawSlice.match(/^\[\d+\]\s*/);
    const bodyStart = verse.start_utf16 + (badgeMatch ? badgeMatch[0].length : 0);
    const bodyEnd = verse.end_utf16;
    if (bodyStart >= bodyEnd) continue;

    const parts = splitVerseBody(text, bodyStart, bodyEnd);
    for (const part of parts) {
      sentences.push({
        id: sentences.length,
        verse: verse.verse,
        text: part.text,
        start_utf16: part.start_utf16,
        end_utf16: part.end_utf16,
      });
    }
  }
  return sentences;
}
