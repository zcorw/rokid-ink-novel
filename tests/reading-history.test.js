import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadingHistory, READING_HISTORY_KEY } from '../agent/lib/reading-history.js';

function memoryStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('reading history deduplicates strictly per book_id and keeps most recent first', () => {
  const store = memoryStore();
  let t = 1000;
  const h = createReadingHistory({ preferenceStore: store, now: () => (t += 100) });
  assert.equal(h.persistence(), 'device');
  assert.equal(h.latest(), null);

  h.record({ book_id: 'book-a', bookTitle: '甲书', chapter: 1, pageIndex: 2, offsetUtf16: 50, verse: 2 });
  h.record({ book_id: 'book-b', bookTitle: '乙书', chapter: 12, pageIndex: 0, offsetUtf16: 0, verse: 1 });
  // Reading chapter 2 of book-a must replace chapter 1 of book-a (1 entry per book!)
  h.record({ book_id: 'book-a', bookTitle: '甲书', chapter: 2, pageIndex: 4, offsetUtf16: 120, verse: 5 });

  const list = h.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].book_id, 'book-a');
  assert.equal(list[0].chapter, 2);
  assert.equal(list[0].pageIndex, 4);
  assert.equal(list[1].book_id, 'book-b');
  assert.equal(h.getBook('book-b').chapter, 12);

  // Reloading from store preserves deduplicated history
  const reloaded = createReadingHistory({ preferenceStore: store });
  assert.equal(reloaded.latest().book_id, 'book-a');
  assert.equal(reloaded.latest().chapter, 2);
  assert.ok(store.getItem(READING_HISTORY_KEY));
});

test('reading history falls back cleanly to session memory when storage is unavailable', () => {
  const h = createReadingHistory({ preferenceStore: null });
  assert.equal(h.persistence(), 'session');
  h.record({ book_id: 'book-a', chapter: 3, pageIndex: 1, offsetUtf16: 20 });
  assert.equal(h.latest().chapter, 3);
  assert.equal(h.removeBook('book-a'), true);
  assert.equal(h.latest(), null);
});
