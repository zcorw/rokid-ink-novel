import {
  buildAnnotatedPages,
  isValidUtf16Range,
  pageIndexForSpan,
  paginateText,
  spanForPage,
} from './ink-pager.js';

export const BOOK_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const WHITE_SPACE = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/gu;

export class NovelModelError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NovelModelError';
    this.code = code;
  }
}

const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = () => { throw new NovelModelError('INVALID_DATA', '小说章节数据格式无效'); };
const projected = (text) => text.replace(WHITE_SPACE, '');

export function validateNovelChapter(chapter) {
  if (!plainObject(chapter)
    || chapter.schema_version !== 1
    || typeof chapter.book_id !== 'string' || !BOOK_ID_PATTERN.test(chapter.book_id)
    || typeof chapter.book_title !== 'string' || !chapter.book_title.length
    || !integer(chapter.chapter, 1)
    || typeof chapter.title !== 'string' || !chapter.title.length
    || typeof chapter.text !== 'string' || !chapter.text.length
    || !Array.isArray(chapter.verses) || !chapter.verses.length) {
    invalid();
  }
  let prevVerse = -1;
  let prevEnd = 0;
  for (let i = 0; i < chapter.verses.length; i++) {
    const v = chapter.verses[i];
    if (!plainObject(v)
      || !integer(v.verse, 0)
      || v.verse <= prevVerse
      || v.index !== i
      || !['heading', 'verse'].includes(v.kind)
      || ((v.verse === 0) !== (v.kind === 'heading'))
      || typeof v.label !== 'string'
      || typeof v.text !== 'string' || !v.text.length
      || v.anchor_id !== `b${chapter.book_id}-c${chapter.chapter}-v${v.verse}`
      || !isValidUtf16Range(chapter.text, v)
      || v.start_utf16 < prevEnd
      || v.end_utf16 <= v.start_utf16
      || !['exact', 'whitespace'].includes(v.offset_match)) {
      invalid();
    }
    const span = chapter.text.slice(v.start_utf16, v.end_utf16);
    if (v.offset_match === 'exact' && span !== v.text) invalid();
    if (v.offset_match === 'whitespace' && (!projected(v.text) || projected(span) !== projected(v.text))) invalid();
    prevVerse = v.verse;
    prevEnd = v.end_utf16;
  }
  return chapter;
}

/**
 * Build paginated display pages with inline verse-number markers (`[1]`, `[2]`, ...)
 * prepended to numbered verses while leaving chapter headings (`verse === 0`) unnumbered
 * and preserving every original character verbatim.
 */
export function buildDisplayNovelPages(chapter, { columns = 21, lines = 10, showVerseNumbers = true } = {}) {
  validateNovelChapter(chapter);
  if (!integer(columns, 1) || columns > 1000 || !integer(lines, 1) || lines > 1000) {
    throw new NovelModelError('INVALID_LAYOUT', '阅读行宽和行数必须为 1–1000 的整数');
  }
  if (!showVerseNumbers) {
    return {
      text: chapter.text,
      verses: chapter.verses,
      pages: paginateText(chapter.text, { columns, lines }),
    };
  }
  try {
    const annotated = buildAnnotatedPages(chapter.text, chapter.verses, {
      columns,
      lines,
      formatPrefix: (verse) => (verse.verse > 0 ? `[${verse.verse}]` : ''),
    });
    return {
      text: annotated.text,
      verses: annotated.spans,
      pages: annotated.pages,
    };
  } catch {
    invalid();
  }
}

export function displayPageIndexForVerse(display, verseNumber) {
  if (!display || !Array.isArray(display.pages) || !Array.isArray(display.verses)) invalid();
  if (!integer(verseNumber, 0)) throw new NovelModelError('INVALID_VERSE', '节编号必须为非负整数');
  try {
    return pageIndexForSpan(display.pages, display.verses, (item) => item.verse === verseNumber);
  } catch (error) {
    if (error?.code === 'NO_SPAN') throw new NovelModelError('NO_VERSE', '当前章节没有这一节');
    if (error?.code === 'INVALID_TARGET') throw new NovelModelError('INVALID_TARGET', '目标节没有对应阅读页');
    invalid();
  }
}

export function displayVerseForPage(display, pageIndex) {
  if (!display || !Array.isArray(display.pages) || !Array.isArray(display.verses)
    || !integer(pageIndex, 0) || pageIndex >= display.pages.length) {
    throw new NovelModelError('INVALID_PAGE', '阅读页编号无效');
  }
  return spanForPage(display.pages, display.verses, pageIndex);
}
