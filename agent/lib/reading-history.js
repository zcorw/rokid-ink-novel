import { BOOK_ID_PATTERN } from './novel-reader-model.js';

// Deduplicates strictly per book_id (1 latest progress entry per book, most-recent first).

export const READING_HISTORY_KEY = 'rokid-ink-novel.reading-history';
export const MAX_HISTORY_ITEMS = 20;

const validBookId = (v) => typeof v === 'string' && BOOK_ID_PATTERN.test(v);
const validChapter = (v) => Number.isSafeInteger(v) && v >= 1;
const validNonNeg = (v) => Number.isSafeInteger(v) && v >= 0;

function runtimeStore() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; }
  catch { return null; }
}

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!validBookId(raw.book_id) || !validChapter(raw.chapter)) return null;
  const bookTitle = typeof raw.bookTitle === 'string' ? raw.bookTitle.slice(0, 80) : '';
  const chapterTitle = typeof raw.chapterTitle === 'string' ? raw.chapterTitle.slice(0, 100) : '';
  const chapterCount = Number.isSafeInteger(raw.chapterCount) && raw.chapterCount >= 1 ? raw.chapterCount : null;
  const pageIndex = validNonNeg(raw.pageIndex) ? raw.pageIndex : 0;
  const offsetUtf16 = validNonNeg(raw.offsetUtf16) ? raw.offsetUtf16 : 0;
  const verse = validNonNeg(raw.verse) ? raw.verse : null;
  const columns = Number.isSafeInteger(raw.columns) && raw.columns >= 1 ? raw.columns : null;
  const lines = Number.isSafeInteger(raw.lines) && raw.lines >= 1 ? raw.lines : null;
  const updatedAt = validNonNeg(raw.updatedAt) ? raw.updatedAt : 0;
  return {
    book_id: raw.book_id,
    bookTitle,
    chapter: raw.chapter,
    chapterTitle,
    chapterCount,
    pageIndex,
    offsetUtf16,
    verse,
    columns,
    lines,
    updatedAt,
  };
}

export function createReadingHistory({ preferenceStore, maxItems = MAX_HISTORY_ITEMS, now = () => Date.now() } = {}) {
  const limit = Number.isSafeInteger(maxItems) && maxItems >= 1 ? maxItems : MAX_HISTORY_ITEMS;
  let items = [];
  let store = preferenceStore === undefined ? runtimeStore() : preferenceStore;
  let persistence = 'session';

  try {
    if (!store || typeof store.getItem !== 'function' || typeof store.setItem !== 'function') store = null;
    if (store) {
      const raw = store.getItem(READING_HISTORY_KEY);
      persistence = 'device';
      if (typeof raw === 'string' && raw.length > 0 && raw.length <= 32768) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const seen = new Set();
            const entries = parsed.map(sanitizeEntry).filter(Boolean);
            entries.sort((a, b) => b.updatedAt - a.updatedAt);
            for (const clean of entries) {
              if (seen.has(clean.book_id)) continue;
              seen.add(clean.book_id);
              items.push(clean);
              if (items.length >= limit) break;
            }
          }
        } catch {
          items = [];
        }
      }
    }
  } catch {
    store = null;
    persistence = 'session';
    items = [];
  }

  function persist() {
    if (!store) return;
    try { store.setItem(READING_HISTORY_KEY, JSON.stringify(items)); }
    catch { store = null; persistence = 'session'; }
  }

  return {
    persistence() { return persistence; },
    latest() { return items.length ? { ...items[0] } : null; },
    getBook(bookId) {
      const found = items.find((entry) => entry.book_id === bookId);
      return found ? { ...found } : null;
    },
    list() { return items.map((entry) => ({ ...entry })); },
    record(input) {
      const entry = sanitizeEntry({
        ...input,
        updatedAt: Number.isSafeInteger(input?.updatedAt) ? input.updatedAt : now(),
      });
      if (!entry) return false;
      items = [
        entry,
        ...items.filter((existing) => existing.book_id !== entry.book_id),
      ].slice(0, limit);
      persist();
      return true;
    },
    removeBook(bookId) {
      const next = items.filter((entry) => entry.book_id !== bookId);
      if (next.length === items.length) return false;
      items = next;
      persist();
      return true;
    },
    clear() {
      items = [];
      persist();
    },
  };
}
