import { BOOK_ID_PATTERN, validateNovelChapter } from './novel-reader-model.js';

export class NovelDataError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'NovelDataError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonempty = (v) => typeof v === 'string' && v.length > 0;
const integer = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const failData = () => { throw new NovelDataError('INVALID_DATA', '返回的小说数据格式异常'); };

// No global URL dependency: Ink hosts may expose fetch without a URL constructor.
function endpointBase(value) {
  if (typeof value !== 'string') throw new NovelDataError('CONFIG', '请先配置有效的 HTTPS 小说服务地址');
  const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(\/[^\s?#]*)?$/i.exec(value.trim());
  if (!match
    || match[1].split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
    || (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535))) {
    throw new NovelDataError('CONFIG', '请先配置有效的 HTTPS 小说服务地址');
  }
  return value.trim().replace(/\/+$/, '');
}

function validateBook(book) {
  return plainObject(book)
    && typeof book.book_id === 'string' && BOOK_ID_PATTERN.test(book.book_id)
    && nonempty(book.title)
    && integer(book.chapter_count, 1)
    && integer(book.verse_count, 1)
    && integer(book.total_chars, 1);
}

function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

/**
 * Transport-only client for `/novel/*` with static X-Api-Key auth, bounded LRU caching,
 * in-flight deduplication, and silent next-chapter prefetching.
 */
export function createNovelDataSource({
  config = {},
  fetchImpl = typeof fetch === 'function' ? fetch : undefined,
  AbortControllerImpl = typeof AbortController === 'function' ? AbortController : undefined,
  setTimeoutFn = typeof setTimeout === 'function' ? setTimeout : undefined,
  clearTimeoutFn = typeof clearTimeout === 'function' ? clearTimeout : undefined,
  prefetchNext = true,
  maxChapterCacheEntries = 24,
  maxChapterPageCacheEntries = 32,
} = {}) {
  let booksCache = null;
  let booksInFlight = null;
  const chapterPageCache = new Map();
  const chapterPageInFlight = new Map();
  const chapterCache = new Map();
  const chapterInFlight = new Map();

  async function getJson(path, query, defaultMissingCode) {
    const base = endpointBase(config.apiUrl);
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    if (!apiKey) throw new NovelDataError('CONFIG', '未配置静态 API 密钥（apiKey）');
    const timeoutMs = config.requestTimeoutMs === undefined ? 10000 : config.requestTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new NovelDataError('CONFIG', '服务超时配置无效');
    if (typeof fetchImpl !== 'function') throw new NovelDataError('NETWORK', '当前环境无法发起网络请求');
    if (typeof setTimeoutFn !== 'function' || typeof clearTimeoutFn !== 'function') {
      throw new NovelDataError('NETWORK', '当前环境不支持超时控制');
    }

    const qs = query
      ? Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&')
      : '';
    const fullUrl = qs ? `${base}${path}?${qs}` : `${base}${path}`;

    let timer;
    let abort;
    try { if (typeof AbortControllerImpl === 'function') abort = new AbortControllerImpl(); } catch { /* ignore */ }

    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeoutFn(() => {
          reject(new NovelDataError('TIMEOUT', '连接小说服务超时，请重试'));
          try { if (abort) abort.abort(); } catch { /* ignore */ }
        }, timeoutMs);
      });

      return await Promise.race([deadline, (async () => {
        const init = {
          headers: { 'X-Api-Key': apiKey, Accept: 'application/json' },
        };
        if (abort) init.signal = abort.signal;
        const response = await fetchImpl(fullUrl, init);
        if (!response || !Number.isInteger(response.status) || typeof response.json !== 'function') failData();
        if (response.status < 200 || response.status >= 300) {
          let code;
          try { code = (await response.json())?.error?.code; } catch { /* ignore */ }
          if (response.status === 401) {
            throw new NovelDataError('UNAUTHORIZED', 'API 密钥无效，请核对配置后重新打包', 401);
          }
          if (response.status === 404) {
            const known = ['NO_BOOK', 'NO_CHAPTER'];
            const resolved = known.includes(code) ? code : defaultMissingCode;
            throw new NovelDataError(
              resolved,
              resolved === 'NO_BOOK' ? '书架中已找不到这本书' : '未找到该章节',
              404,
            );
          }
          if (response.status === 400) {
            throw new NovelDataError(code || 'INVALID_REQUEST', '请求参数无效', 400);
          }
          if (response.status === 502) {
            throw new NovelDataError('INVALID_DATA', '云端小说数据校验失败', 502);
          }
          throw new NovelDataError('SERVICE', '小说服务暂时不可用，请重试', response.status);
        }
        try { return await response.json(); }
        catch { throw new NovelDataError('INVALID_DATA', '返回的小说数据格式无效'); }
      })()]);
    } catch (error) {
      if (error instanceof NovelDataError) throw error;
      throw new NovelDataError('NETWORK', '网络连接失败，请检查网络后重试');
    } finally {
      if (timer !== undefined) clearTimeoutFn(timer);
    }
  }

  async function fetchBooks() {
    const result = await getJson('/novel/books', null, 'NO_BOOK');
    if (!plainObject(result) || !Array.isArray(result.books)) failData();
    const seen = new Set();
    for (const book of result.books) {
      if (!validateBook(book) || seen.has(book.book_id)) failData();
      seen.add(book.book_id);
    }
    return result.books;
  }

  async function readBooks({ bypassCache = false } = {}) {
    if (!bypassCache && booksCache) return booksCache.slice();
    if (!bypassCache && booksInFlight) return (await booksInFlight).slice();
    const pending = fetchBooks().then((list) => {
      booksCache = list;
      return list;
    }).finally(() => {
      if (booksInFlight === pending) booksInFlight = null;
    });
    booksInFlight = pending;
    return (await pending).slice();
  }

  async function fetchChaptersPage(bookId, offset, limit, order) {
    const result = await getJson(
      `/novel/books/${encodeURIComponent(bookId)}/chapters`,
      { offset, limit, order },
      'NO_BOOK',
    );
    if (!plainObject(result) || !validateBook(result.book) || result.book.book_id !== bookId
      || !integer(result.total_chapters, 1) || !Array.isArray(result.chapters)) {
      failData();
    }
    for (const ch of result.chapters) {
      if (!plainObject(ch) || !integer(ch.chapter_number, 1) || !nonempty(ch.title)
        || !integer(ch.verse_count, 1) || !integer(ch.char_count, 1)) {
        failData();
      }
    }
    return result;
  }

  async function readChapters(bookId, { offset = 0, limit = 100, order = 'asc', bypassCache = false } = {}) {
    if (typeof bookId !== 'string' || !BOOK_ID_PATTERN.test(bookId)) {
      throw new NovelDataError('INVALID_BOOK', '书籍标识无效');
    }
    const key = `${bookId}:${offset}:${limit}:${order}`;
    if (!bypassCache && chapterPageCache.has(key)) {
      const hit = chapterPageCache.get(key);
      remember(chapterPageCache, key, hit, maxChapterPageCacheEntries);
      return hit;
    }
    if (!bypassCache && chapterPageInFlight.has(key)) return chapterPageInFlight.get(key);
    const pending = fetchChaptersPage(bookId, offset, limit, order).then((res) => {
      remember(chapterPageCache, key, res, maxChapterPageCacheEntries);
      return res;
    }).finally(() => {
      if (chapterPageInFlight.get(key) === pending) chapterPageInFlight.delete(key);
    });
    chapterPageInFlight.set(key, pending);
    return pending;
  }

  async function fetchChapter(bookId, chapter) {
    const result = await getJson(
      `/novel/books/${encodeURIComponent(bookId)}/chapter/${chapter}`,
      null,
      'NO_CHAPTER',
    );
    if (!plainObject(result) || result.book_id !== bookId || result.chapter !== chapter
      || !integer(result.chapter_count, 1)) {
      failData();
    }
    try { validateNovelChapter(result); } catch { failData(); }
    return result;
  }

  function loadChapterCached(bookId, chapter) {
    const key = `${bookId}:${chapter}`;
    if (chapterCache.has(key)) {
      const hit = chapterCache.get(key);
      remember(chapterCache, key, hit, maxChapterCacheEntries);
      return Promise.resolve(hit);
    }
    if (chapterInFlight.has(key)) return chapterInFlight.get(key);
    const pending = fetchChapter(bookId, chapter).then((res) => {
      remember(chapterCache, key, res, maxChapterCacheEntries);
      return res;
    }).finally(() => {
      if (chapterInFlight.get(key) === pending) chapterInFlight.delete(key);
    });
    chapterInFlight.set(key, pending);
    return pending;
  }

  async function readChapter(bookId, chapter) {
    if (typeof bookId !== 'string' || !BOOK_ID_PATTERN.test(bookId)) {
      throw new NovelDataError('INVALID_BOOK', '书籍标识无效');
    }
    if (!integer(chapter, 1)) {
      throw new NovelDataError('INVALID_CHAPTER', '章节编号必须为正整数');
    }
    const result = await loadChapterCached(bookId, chapter);
    if (prefetchNext && integer(result.next_chapter, 1)) {
      loadChapterCached(bookId, result.next_chapter).catch(() => {});
    }
    return result;
  }

  function clearCaches() {
    booksCache = null;
    chapterPageCache.clear();
    chapterCache.clear();
  }

  return {
    readBooks,
    readChapters,
    readChapter,
    clearCaches,
  };
}
