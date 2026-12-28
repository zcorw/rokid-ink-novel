import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDisplayNovelPages,
  displayPageIndexForVerse,
  displayVerseForPage,
  validateNovelChapter,
} from '../agent/lib/novel-reader-model.js';

function makeChapter() {
  const title = '第1章 科学边界';
  const v1 = '汪淼觉得，来找他的这四个人是一个奇怪的组合😀。'.repeat(4);
  const v2 = '两名警察，一名军人，还有一名像是搞科研的。'.repeat(4);
  const text = `${title}\n\n${v1}\n${v2}`;
  const verses = [
    { verse: 0, index: 0, kind: 'heading', label: '', text: title, anchor_id: 'bthree-body-c1-v0', start_utf16: 0, end_utf16: title.length, offset_match: 'exact' },
    { verse: 1, index: 1, kind: 'verse', label: '1', text: v1, anchor_id: 'bthree-body-c1-v1', start_utf16: title.length + 2, end_utf16: title.length + 2 + v1.length, offset_match: 'exact' },
    { verse: 2, index: 2, kind: 'verse', label: '2', text: v2, anchor_id: 'bthree-body-c1-v2', start_utf16: title.length + 2 + v1.length + 1, end_utf16: text.length, offset_match: 'exact' },
  ];
  return {
    schema_version: 1,
    book_id: 'three-body',
    book_title: '三体',
    chapter: 1,
    title,
    text,
    verses,
  };
}

test('validateNovelChapter and buildDisplayNovelPages render [1]/[2] markers while keeping heading unnumbered', () => {
  const ch = makeChapter();
  validateNovelChapter(ch);
  const display = buildDisplayNovelPages(ch, { columns: 21, lines: 5 });
  assert(display.pages.length >= 2);
  assert(display.text.startsWith('第1章 科学边界\n\n[1]'));
  assert(display.text.includes('[2]'));

  const p2 = displayPageIndexForVerse(display, 2);
  assert(p2 >= 0 && p2 < display.pages.length);
  const vOnFirst = displayVerseForPage(display, 0);
  assert.ok(vOnFirst);
});

test('validateNovelChapter rejects invalid UTF-16 slice or mismatched heading kind', () => {
  const bad = makeChapter();
  bad.verses[1].end_utf16 += 1;
  assert.throws(() => validateNovelChapter(bad), /INVALID_DATA|格式无效/);

  const badKind = makeChapter();
  badKind.verses[0].kind = 'verse';
  assert.throws(() => validateNovelChapter(badKind));
});
