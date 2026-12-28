import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDisplayNovelPages } from '../agent/lib/novel-reader-model.js';
import { extractDisplaySentences, safeUtf16SliceEnd } from '../agent/lib/sentence-split.js';

test('extractDisplaySentences splits Japanese, Chinese, and English sentences with exact UTF-16 slices', () => {
  const title = '第一章 1';
  const v1 = '暗い階段を下りていった。「本当か？」と彼は言った。次の瞬間、明かりが消えた！';
  const v2 = '「待ってくれ。」\n「もう遅い！」';
  const v3 = 'Version 3.14 is ready. Are you sure? 😀Next sentence.';
  const text = `${title}\n\n${v1}\n${v2}\n${v3}`;
  const p1 = title.length + 2;
  const p2 = p1 + v1.length + 1;
  const p3 = p2 + v2.length + 1;

  const chapter = {
    schema_version: 1,
    book_id: 'byakuyako',
    book_title: '白夜行',
    chapter: 1,
    title,
    text,
    verses: [
      { verse: 0, index: 0, kind: 'heading', label: '', text: title, anchor_id: 'bbyakuyako-c1-v0', start_utf16: 0, end_utf16: title.length, offset_match: 'exact' },
      { verse: 1, index: 1, kind: 'verse', label: '1', text: v1, anchor_id: 'bbyakuyako-c1-v1', start_utf16: p1, end_utf16: p1 + v1.length, offset_match: 'exact' },
      { verse: 2, index: 2, kind: 'verse', label: '2', text: v2, anchor_id: 'bbyakuyako-c1-v2', start_utf16: p2, end_utf16: p2 + v2.length, offset_match: 'exact' },
      { verse: 3, index: 3, kind: 'verse', label: '3', text: v3, anchor_id: 'bbyakuyako-c1-v3', start_utf16: p3, end_utf16: text.length, offset_match: 'exact' },
    ],
  };

  const display = buildDisplayNovelPages(chapter, { columns: 21, lines: 10 });
  const sentences = extractDisplaySentences(display);

  assert.deepEqual(sentences.map((s) => s.text), [
    '暗い階段を下りていった。',
    '「本当か？」と彼は言った。',
    '次の瞬間、明かりが消えた！',
    '「待ってくれ。」',
    '「もう遅い！」',
    'Version 3.14 is ready.',
    'Are you sure?',
    '😀Next sentence.',
  ]);

  // Every sentence slice must match display.text verbatim and exclude [N] verse prefixes
  for (const s of sentences) {
    assert.equal(display.text.slice(s.start_utf16, s.end_utf16), s.text);
    assert.doesNotMatch(s.text, /^\[\d+\]/);
  }

  // Surrogate pair safety: slicing 1 UTF-16 code unit into '😀Next' must advance to 2
  const emojiStart = sentences[7].start_utf16;
  assert.equal(safeUtf16SliceEnd(display.text, emojiStart, 1), emojiStart + 2);
});
