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
  const translationCache = new Map();

  async function requestJson(method, path, { query = null, body = null, defaultMissingCode = 'NOT_FOUND', timeoutOverride } = {}) {
    const base = endpointBase(config.apiUrl);
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
    if (!apiKey) throw new NovelDataError('CONFIG', '未配置静态 API 密钥（apiKey）');
    const timeoutMs = timeoutOverride !== undefined
      ? timeoutOverride
      : (config.requestTimeoutMs === undefined ? 10000 : config.requestTimeoutMs);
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
          reject(new NovelDataError('TIMEOUT', method === 'POST' ? '翻译请求超时，请重试' : '连接小说服务超时，请重试'));
          try { if (abort) abort.abort(); } catch { /* ignore */ }
        }, timeoutMs);
      });

      return await Promise.race([deadline, (async () => {
        const headers = { 'X-Api-Key': apiKey, Accept: 'application/json' };
        if (body !== null) headers['Content-Type'] = 'application/json';
        const init = {
          method,
          headers,
          ...(body !== null ? { body: JSON.stringify(body) } : {}),
          ...(abort ? { signal: abort.signal } : {}),
        };
        const response = await fetchImpl(fullUrl, init);
        if (!response || !Number.isInteger(response.status) || typeof response.json !== 'function') failData();
        if (response.status < 200 || response.status >= 300) {
          let code;
          try { code = (await response.json())?.error?.code; } catch { /* ignore */ }
          if (response.status === 401) {
            throw new NovelDataError('UNAUTHORIZED', 'API 密钥无效，请核对配置后重新打包', 401);
          }
          if (response.status === 429) {
            throw new NovelDataError('RATE_LIMITED', '翻译请求过于频繁，请稍后重试', 429);
          }
          if (response.status === 503 && code === 'TRANSLATE_NOT_CONFIGURED') {
            throw new NovelDataError('TRANSLATE_NOT_CONFIGURED', '云端尚未配置 Gemini 翻译密钥', 503);
          }
          if (response.status === 404) {
            const known = ['NO_BOOK', 'NO_CHAPTER', 'JOB_NOT_FOUND'];
            const resolved = known.includes(code) ? code : defaultMissingCode;
            throw new NovelDataError(
              resolved,
              resolved === 'NO_BOOK'
                ? '书架中已找不到这本书'
                : resolved === 'JOB_NOT_FOUND'
                  ? '翻译任务已过期，请重试'
                  : '未找到该章节',
              404,
            );
          }
          if (response.status === 400) {
            throw new NovelDataError(code || 'INVALID_REQUEST', '请求参数无效', 400);
          }
          if (response.status === 502) {
            throw new NovelDataError(
              code || 'INVALID_DATA',
              code === 'GEMINI_AUTH_FAILED'
                ? 'Gemini 密钥无效或无权限'
                : code === 'GEMINI_MODEL_NOT_FOUND'
                  ? '翻译模型不可用，请检查云端 GEMINI_MODEL'
                  : (method === 'POST' ? '翻译服务调用失败，请重试' : '云端小说数据校验失败'),
              502,
            );
          }
          throw new NovelDataError('SERVICE', method === 'POST' ? '翻译服务暂时不可用，请重试' : '小说服务暂时不可用，请重试', response.status);
        }
        try { return await response.json(); }
        catch { throw new NovelDataError('INVALID_DATA', '返回的数据格式无效'); }
      })()]);
    } catch (error) {
      if (error instanceof NovelDataError) throw error;
      const isTranslate = method === 'POST' || path.startsWith('/novel/translate');
      throw new NovelDataError(
        'NETWORK',
        isTranslate ? '翻译请求中断或超时，请重试' : '网络连接失败，请检查网络后重试',
      );
    } finally {
      if (timer !== undefined) clearTimeoutFn(timer);
    }
  }

  async function getJson(path, query, defaultMissingCode) {
    return requestJson('GET', path, { query, defaultMissingCode });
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

  async function translateSentences({
    sentences,
    contextBefore = '',
    targetLang = 'zh-CN',
    isCancelled = null,
    onProgress = null,
    pollIntervalOverrideMs = null,
    maxTotalWaitMs = 28000,
  } = {}) {
    if (!Array.isArray(sentences) || !sentences.length) {
      throw new NovelDataError('INVALID_SENTENCES', '请先选择至少一句原文');
    }
    const clean = sentences.map((s) => String(s || '').trim()).filter(Boolean);
    if (!clean.length) throw new NovelDataError('INVALID_SENTENCES', '请先选择至少一句原文');
    const ctx = typeof contextBefore === 'string' ? contextBefore.trim().slice(-240) : '';
    const cacheKey = JSON.stringify({ targetLang, clean, ctx });
    if (translationCache.has(cacheKey)) {
      const hit = translationCache.get(cacheKey);
      remember(translationCache, cacheKey, hit, 48);
      return { ...hit, cached: true };
    }
    const baseTimeout = config.requestTimeoutMs === undefined ? 10000 : config.requestTimeoutMs;
    const initialTimeout = Math.max(baseTimeout, 10000);
    let result = await requestJson('POST', '/novel/translate', {
      body: { sentences: clean, contextBefore: ctx, targetLang, asyncFallback: true },
      timeoutOverride: initialTimeout,
    });

    if (plainObject(result) && result.status === 'running' && nonempty(result.job_id)) {
      const jobId = result.job_id;
      const startedAt = Date.now();
      let attempt = 0;
      while (Date.now() - startedAt < maxTotalWaitMs) {
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw new NovelDataError('CANCELLED', '已取消翻译');
        }
        attempt += 1;
        if (typeof onProgress === 'function') {
          try { onProgress({ status: 'running', attempt, jobId }); } catch { /* ignore */ }
        }
        const rawDelay = pollIntervalOverrideMs !== null && pollIntervalOverrideMs !== undefined
          ? pollIntervalOverrideMs
          : (Number(result.poll_after_ms) || 800);
        const delayMs = Math.max(20, Math.min(2000, rawDelay));
        await new Promise((resolve) => setTimeoutFn(resolve, delayMs));
        if (typeof isCancelled === 'function' && isCancelled()) {
          throw new NovelDataError('CANCELLED', '已取消翻译');
        }
        result = await requestJson('GET', `/novel/translate/jobs/${encodeURIComponent(jobId)}`, {
          defaultMissingCode: 'JOB_NOT_FOUND',
          timeoutOverride: Math.min(baseTimeout, 5000),
        });
        if (plainObject(result) && nonempty(result.translation)) break;
        if (!plainObject(result) || result.status !== 'running') break;
      }
      if (!plainObject(result) || !nonempty(result.translation)) {
        throw new NovelDataError('TIMEOUT', '翻译生成超时，请重试');
      }
    }

    if (!plainObject(result) || !nonempty(result.translation)) {
      throw new NovelDataError('INVALID_DATA', '翻译返回内容为空');
    }
    const entry = {
      translation: result.translation,
      model: typeof result.model === 'string' ? result.model : '',
      cached: Boolean(result.cached),
      sentenceCount: clean.length,
    };
    remember(translationCache, cacheKey, entry, 48);
    return entry;
  }

  function clearCaches() {
    booksCache = null;
    chapterPageCache.clear();
    chapterCache.clear();
    translationCache.clear();
  }

  return {
    readBooks,
    readChapters,
    readChapter,
    translateSentences,
    clearCaches,
  };
}
