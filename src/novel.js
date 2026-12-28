// Read-only D1 metadata + integrity-checked R2 100-chapter JSONL shards.
import { COMMON_CORS_HEADERS, jsonResponse, requireApiKey } from './auth.js';

export const BOOK_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const WHITE_SPACE = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/gu;

const SQL = {
  books: `
    SELECT book_id, title, author, summary, category, source_format,
           chapter_count, verse_count, total_chars, sort_order, updated_at
    FROM novels
    WHERE published = 1
    ORDER BY sort_order ASC, updated_at DESC, book_id ASC
  `,
  book: `
    SELECT book_id, title, author, summary, category, source_format, source_hash,
           chapter_count, verse_count, total_chars, object_prefix, sort_order, updated_at
    FROM novels
    WHERE book_id = ? AND published = 1
    LIMIT 1
  `,
  volumes: `
    SELECT volume_index, title, start_chapter, end_chapter
    FROM novel_volumes
    WHERE book_id = ?
    ORDER BY volume_index ASC
  `,
  chaptersAsc: `
    SELECT chapter_number, title, volume_index, verse_count, char_count
    FROM novel_chapters
    WHERE book_id = ?
    ORDER BY chapter_number ASC
    LIMIT ? OFFSET ?
  `,
  chaptersDesc: `
    SELECT chapter_number, title, volume_index, verse_count, char_count
    FROM novel_chapters
    WHERE book_id = ?
    ORDER BY chapter_number DESC
    LIMIT ? OFFSET ?
  `,
  chapterMeta: `
    SELECT chapter_number, title, volume_index, verse_count, char_count,
           object_key, object_offset, object_bytes, object_sha256
    FROM novel_chapters
    WHERE book_id = ? AND chapter_number = ?
    LIMIT 1
  `,
};

class NovelError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const invalidData = () => new NovelError(502, 'NOVEL_INTEGRITY_ERROR', 'Stored novel data failed integrity validation.');
const requireValid = (condition) => { if (!condition) throw invalidData(); };
const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value) => typeof value === 'string' && value.length > 0;
const withoutSpace = (value) => value.replace(WHITE_SPACE, '');
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);

async function sha256Hex(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeUtf16Boundary(text, offset) {
  if (offset <= 0 || offset >= text.length) return true;
  const prev = text.charCodeAt(offset - 1);
  const next = text.charCodeAt(offset);
  return !(prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}

function validUtf16Range(text, range) {
  return integer(range.start_utf16, 0)
    && integer(range.end_utf16, 0)
    && range.start_utf16 < range.end_utf16
    && range.end_utf16 <= text.length
    && safeUtf16Boundary(text, range.start_utf16)
    && safeUtf16Boundary(text, range.end_utf16);
}

function parseIntParam(raw, name, min, max, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const pattern = min === 0 ? /^(?:0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/;
  if (typeof raw !== 'string' || !pattern.test(raw)) {
    throw new NovelError(400, `INVALID_${name.toUpperCase()}`, `Invalid ${name} parameter.`);
  }
  const num = Number(raw);
  if (!integer(num, min) || (max !== undefined && num > max)) {
    throw new NovelError(400, `INVALID_${name.toUpperCase()}`, `${name} is out of allowed range.`);
  }
  return num;
}

async function first(db, sql, values) {
  try { return await db.prepare(sql).bind(...values).first(); }
  catch { throw new NovelError(503, 'D1_READ_FAILED', 'Novel metadata could not be read.'); }
}

async function all(db, sql, values) {
  try {
    const result = await db.prepare(sql).bind(...values).all();
    if (!result || result.success === false || !Array.isArray(result.results)) throw new Error();
    return result.results;
  } catch {
    throw new NovelError(503, 'D1_READ_FAILED', 'Novel metadata could not be read.');
  }
}

export function validateStoredChapter(body, book, metadata, chapterNum) {
  requireValid(
    plainObject(body)
    && body.schema_version === 1
    && body.book_id === book.book_id
    && body.book_title === book.title
    && body.chapter === chapterNum
    && nonempty(body.title)
    && body.title === metadata.title
    && nonempty(body.text)
    && plainObject(body.source)
    && typeof body.source.sha256 === 'string'
    && body.source.sha256.toLowerCase() === book.source_hash.toLowerCase()
    && Array.isArray(body.verses)
    && body.verses.length === metadata.verse_count
    && body.verses.length > 0,
  );

  let prevVerse = -1;
  let prevEnd = 0;
  for (let i = 0; i < body.verses.length; i++) {
    const v = body.verses[i];
    requireValid(
      plainObject(v)
      && integer(v.verse, 0)
      && v.verse > prevVerse
      && v.index === i
      && ['heading', 'verse'].includes(v.kind)
      && ((v.verse === 0) === (v.kind === 'heading'))
      && typeof v.label === 'string'
      && nonempty(v.text)
      && v.anchor_id === `b${book.book_id}-c${chapterNum}-v${v.verse}`
      && validUtf16Range(body.text, v)
      && v.start_utf16 >= prevEnd
      && ['exact', 'whitespace'].includes(v.offset_match),
    );
    const span = body.text.slice(v.start_utf16, v.end_utf16);
    if (v.offset_match === 'exact') requireValid(span === v.text);
    if (v.offset_match === 'whitespace') requireValid(nonempty(withoutSpace(v.text)) && withoutSpace(span) === withoutSpace(v.text));
    prevVerse = v.verse;
    prevEnd = v.end_utf16;
  }
  return body;
}

async function readChapterFromR2(bucket, book, metadata, chapterNum) {
  const hash16 = book.source_hash.slice(0, 16).toLowerCase();
  const expectedPrefix = `novels/v1/${book.book_id}/${hash16}`;
  requireValid(
    book.object_prefix === expectedPrefix
    && metadata.chapter_number === chapterNum
    && integer(metadata.verse_count, 1)
    && typeof metadata.object_key === 'string'
    && metadata.object_key.startsWith(`${expectedPrefix}/`)
    && metadata.object_key.endsWith('.jsonl')
    && SHA256_PATTERN.test(metadata.object_sha256)
    && integer(metadata.object_offset, 0)
    && integer(metadata.object_bytes, 1)
    && Number.isSafeInteger(metadata.object_offset + metadata.object_bytes),
  );

  let obj;
  try {
    obj = await bucket.get(metadata.object_key, {
      range: { offset: metadata.object_offset, length: metadata.object_bytes },
    });
  } catch {
    throw new NovelError(503, 'R2_READ_FAILED', 'Novel chapter storage could not be read.');
  }
  if (!obj) throw new NovelError(502, 'R2_OBJECT_MISSING', 'Indexed novel chapter shard is unavailable.');
  requireValid(obj.key === metadata.object_key);

  let bytes;
  try { bytes = new Uint8Array(await obj.arrayBuffer()); }
  catch { throw new NovelError(503, 'R2_READ_FAILED', 'Novel chapter storage could not be read.'); }

  requireValid(bytes.byteLength === metadata.object_bytes && (await sha256Hex(bytes)) === metadata.object_sha256.toLowerCase());

  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw invalidData(); }

  return validateStoredChapter(body, book, metadata, chapterNum);
}

const READ_STYLES = 'body{font:20px/1.8 system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;color:#17251c;background:#f8faf8}h1{font-size:1.5rem}main{white-space:pre-wrap;overflow-wrap:anywhere}.vnum{font-size:.75em;color:#2f6c43;margin-right:.25em}';
let htmlCsp;
async function getHtmlCsp() {
  if (!htmlCsp) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(READ_STYLES)));
    const b64 = btoa(String.fromCharCode(...hash));
    htmlCsp = `default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'sha256-${b64}'`;
  }
  return htmlCsp;
}

async function renderHtmlChapter(body) {
  let cursor = 0;
  let article = '';
  for (const v of body.verses) {
    article += escapeHtml(body.text.slice(cursor, v.start_utf16));
    const badge = v.verse > 0 ? `<span class="vnum">[${v.verse}]</span>` : '';
    article += `<span id="${escapeHtml(v.anchor_id)}">${badge}${escapeHtml(body.text.slice(v.start_utf16, v.end_utf16))}</span>`;
    cursor = v.end_utf16;
  }
  article += escapeHtml(body.text.slice(cursor));
  const title = `${body.book_title} · ${body.title}`;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${READ_STYLES}</style></head><body><h1>${escapeHtml(title)}</h1><main>${article}</main></body></html>`;
  return new Response(html, {
    headers: {
      ...COMMON_CORS_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': await getHtmlCsp(),
    },
  });
}

function validateBookRow(row) {
  requireValid(
    plainObject(row)
    && BOOK_ID_PATTERN.test(row.book_id)
    && nonempty(row.title)
    && integer(row.chapter_count, 1)
    && integer(row.verse_count, 1)
    && integer(row.total_chars, 1),
  );
  return {
    book_id: row.book_id,
    title: row.title,
    author: typeof row.author === 'string' ? row.author : '',
    summary: typeof row.summary === 'string' ? row.summary : '',
    category: typeof row.category === 'string' ? row.category : '',
    source_format: typeof row.source_format === 'string' ? row.source_format : 'txt',
    chapter_count: row.chapter_count,
    verse_count: row.verse_count,
    total_chars: row.total_chars,
    sort_order: Number.isSafeInteger(row.sort_order) ? row.sort_order : 0,
    updated_at: Number.isSafeInteger(row.updated_at) ? row.updated_at : 0,
  };
}

export async function handleNovelRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/novel/')) return null;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...COMMON_CORS_HEADERS,
        Allow: 'GET, OPTIONS',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'X-Api-Key, Accept',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'GET') {
    return jsonResponse(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
      405,
      { Allow: 'GET, OPTIONS' },
    );
  }

  const authError = requireApiKey(request, env);
  if (authError) return authError;

  try {
    const db = env?.NOVEL_DB;
    if (!db || typeof db.prepare !== 'function') {
      throw new NovelError(503, 'D1_UNAVAILABLE', 'Novel metadata storage is unavailable.');
    }

    // Route 1: GET /novel/books
    if (url.pathname === '/novel/books') {
      const rows = await all(db, SQL.books, []);
      return jsonResponse({ books: rows.map(validateBookRow) });
    }

    // Route 2: GET /novel/books/:bookId/chapters?offset=0&limit=100&order=asc|desc
    const chaptersMatch = /^\/novel\/books\/([^/]+)\/chapters$/.exec(url.pathname);
    if (chaptersMatch) {
      const bookId = decodeURIComponent(chaptersMatch[1]);
      if (!BOOK_ID_PATTERN.test(bookId)) {
        throw new NovelError(400, 'INVALID_BOOK', 'Invalid book_id.');
      }
      const order = url.searchParams.get('order') || 'asc';
      if (order !== 'asc' && order !== 'desc') {
        throw new NovelError(400, 'INVALID_ORDER', 'order must be asc or desc.');
      }
      const offset = parseIntParam(url.searchParams.get('offset'), 'offset', 0, undefined, 0);
      const limit = parseIntParam(url.searchParams.get('limit'), 'limit', 1, 200, 100);

      const bookRow = await first(db, SQL.book, [bookId]);
      if (!bookRow) throw new NovelError(404, 'NO_BOOK', 'Book was not found.');
      const book = validateBookRow(bookRow);

      const volumes = await all(db, SQL.volumes, [bookId]);
      const chapterRows = await all(db, order === 'desc' ? SQL.chaptersDesc : SQL.chaptersAsc, [bookId, limit, offset]);
      const chapters = chapterRows.map((ch) => {
        requireValid(
          integer(ch.chapter_number, 1)
          && ch.chapter_number <= book.chapter_count
          && nonempty(ch.title)
          && integer(ch.verse_count, 1)
          && integer(ch.char_count, 1),
        );
        return {
          chapter_number: ch.chapter_number,
          title: ch.title,
          volume_index: Number.isSafeInteger(ch.volume_index) ? ch.volume_index : null,
          verse_count: ch.verse_count,
          char_count: ch.char_count,
        };
      });

      return jsonResponse({
        book,
        total_chapters: book.chapter_count,
        offset,
        limit,
        order,
        volumes,
        chapters,
      });
    }

    // Route 3: GET /novel/books/:bookId/chapter/:chapter
    const chapterMatch = /^\/novel\/books\/([^/]+)\/chapter\/([^/]+)$/.exec(url.pathname);
    if (chapterMatch) {
      const bookId = decodeURIComponent(chapterMatch[1]);
      if (!BOOK_ID_PATTERN.test(bookId)) {
        throw new NovelError(400, 'INVALID_BOOK', 'Invalid book_id.');
      }
      const chapterNum = parseIntParam(decodeURIComponent(chapterMatch[2]), 'chapter', 1);

      const bookRow = await first(db, SQL.book, [bookId]);
      if (!bookRow) throw new NovelError(404, 'NO_BOOK', 'Book was not found.');
      requireValid(SHA256_PATTERN.test(bookRow.source_hash));
      validateBookRow(bookRow);

      const meta = await first(db, SQL.chapterMeta, [bookId, chapterNum]);
      if (!meta) throw new NovelError(404, 'NO_CHAPTER', 'Chapter was not found.');

      const bucket = env?.NOVEL_BUCKET;
      if (!bucket || typeof bucket.get !== 'function') {
        throw new NovelError(503, 'R2_UNAVAILABLE', 'Novel chapter storage is unavailable.');
      }
      const body = await readChapterFromR2(bucket, bookRow, meta, chapterNum);
      return jsonResponse({
        ...body,
        chapter_count: bookRow.chapter_count,
        prev_chapter: chapterNum > 1 ? chapterNum - 1 : null,
        next_chapter: chapterNum < bookRow.chapter_count ? chapterNum + 1 : null,
      });
    }

    // Route 4: GET /novel/read?book=:bookId&chapter=:chapter
    if (url.pathname === '/novel/read') {
      const bookId = url.searchParams.get('book') || '';
      if (!BOOK_ID_PATTERN.test(bookId)) throw new NovelError(400, 'INVALID_BOOK', 'Invalid book parameter.');
      const chapterNum = parseIntParam(url.searchParams.get('chapter'), 'chapter', 1);

      const bookRow = await first(db, SQL.book, [bookId]);
      if (!bookRow) throw new NovelError(404, 'NO_BOOK', 'Book was not found.');
      requireValid(SHA256_PATTERN.test(bookRow.source_hash));
      validateBookRow(bookRow);

      const meta = await first(db, SQL.chapterMeta, [bookId, chapterNum]);
      if (!meta) throw new NovelError(404, 'NO_CHAPTER', 'Chapter was not found.');

      const bucket = env?.NOVEL_BUCKET;
      if (!bucket || typeof bucket.get !== 'function') {
        throw new NovelError(503, 'R2_UNAVAILABLE', 'Novel chapter storage is unavailable.');
      }
      const body = await readChapterFromR2(bucket, bookRow, meta, chapterNum);
      return await renderHtmlChapter(body);
    }

    throw new NovelError(404, 'NOT_FOUND', 'Novel route not found.');
  } catch (error) {
    if (error instanceof NovelError) {
      return jsonResponse({ error: { code: error.code, message: error.message } }, error.status);
    }
    return jsonResponse({ error: { code: 'NOVEL_READ_FAILED', message: 'Novel data could not be read.' } }, 503);
  }
}
