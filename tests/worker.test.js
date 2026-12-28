import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { handleDocHubProxyRequest, validateDocHubBaseUrl } from '../src/dochub-proxy.js';

const API_KEY = 'test-secret-novel-key-2026';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function makeFixture() {
  const sourceHash = 'a'.repeat(64);
  const prefix = `novels/v1/demo-book/${sourceHash.slice(0, 16)}`;
  const shardKey = `${prefix}/c0001-0100.jsonl`;

  const book = {
    book_id: 'demo-book',
    title: '测试长篇小说',
    author: '测试作者',
    summary: '测试简介',
    category: '科幻',
    source_format: 'txt',
    source_hash: sourceHash,
    chapter_count: 3,
    verse_count: 0,
    total_chars: 0,
    object_prefix: prefix,
    sort_order: 0,
    updated_at: 1700000000000,
  };

  const chapterMeta = new Map();
  const buffers = [];
  let offset = 0;

  for (let ch = 1; ch <= 3; ch++) {
    const title = `第${ch}章 标题`;
    const v1 = `第${ch}章第一😀节 <script>alert(1)</script> 原文。`;
    const v2 = `第${ch}章第二节正文内容。`;
    const text = `${title}\n\n${v1}\n${v2}`;
    const verses = [
      { verse: 0, index: 0, kind: 'heading', label: '', text: title, anchor_id: `bdemo-book-c${ch}-v0`, start_utf16: 0, end_utf16: title.length, offset_match: 'exact' },
      { verse: 1, index: 1, kind: 'verse', label: '1', text: v1, anchor_id: `bdemo-book-c${ch}-v1`, start_utf16: title.length + 2, end_utf16: title.length + 2 + v1.length, offset_match: 'exact' },
      { verse: 2, index: 2, kind: 'verse', label: '2', text: v2, anchor_id: `bdemo-book-c${ch}-v2`, start_utf16: title.length + 2 + v1.length + 1, end_utf16: text.length, offset_match: 'exact' },
    ];
    const obj = {
      schema_version: 1,
      book_id: 'demo-book',
      book_title: book.title,
      chapter: ch,
      title,
      text,
      source: { sha256: sourceHash, format: 'txt' },
      verses,
    };
    const bytes = Buffer.from(JSON.stringify(obj), 'utf8');
    chapterMeta.set(ch, {
      chapter_number: ch,
      title,
      volume_index: 1,
      verse_count: verses.length,
      char_count: text.length,
      object_key: shardKey,
      object_offset: offset,
      object_bytes: bytes.length,
      object_sha256: sha256(bytes),
    });
    book.verse_count += verses.length;
    book.total_chars += text.length;
    buffers.push(bytes, Buffer.from('\n', 'utf8'));
    offset += bytes.length + 1;
  }

  const shardBytes = Buffer.concat(buffers);
  const objects = new Map([[shardKey, shardBytes]]);
  const state = { tamperR2: false };

  const env = {
    NOVEL_API_KEY: API_KEY,
    DOCHUB_API_URL: 'https://api.dochub.test',
    DOCHUB_PROJECT_KEY: 'rokid-ink-novel',
    NOVEL_DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              async first() {
                if (sql.includes('FROM novels')) return values[0] === 'demo-book' ? { ...book } : null;
                if (sql.includes('FROM novel_chapters')) {
                  return values[0] === 'demo-book' ? chapterMeta.get(values[1]) || null : null;
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM novels')) return { success: true, results: [{ ...book }] };
                if (sql.includes('FROM novel_volumes')) {
                  return { success: true, results: [{ volume_index: 1, title: '第一卷', start_chapter: 1, end_chapter: 3 }] };
                }
                if (sql.includes('FROM novel_chapters')) {
                  const [, limit, off] = values;
                  const rows = [...chapterMeta.values()];
                  if (sql.includes('ORDER BY chapter_number DESC')) rows.reverse();
                  return { success: true, results: rows.slice(off, off + limit) };
                }
                return { success: true, results: [] };
              },
            };
          },
        };
      },
    },
    NOVEL_BUCKET: {
      async get(key, options) {
        const raw = objects.get(key);
        if (!raw) return null;
        return {
          key,
          async arrayBuffer() {
            const slice = Buffer.from(raw.subarray(options.range.offset, options.range.offset + options.range.length));
            if (state.tamperR2) slice[0] ^= 0xff;
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          },
        };
      },
    },
  };
  return { env, state };
}

function authedRequest(path, { method = 'GET', apiKey = API_KEY, headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (apiKey !== null) h.set('X-Api-Key', apiKey);
  return new Request(`https://novel.worker.test${path}`, { method, headers: h, body });
}

test('Worker enforces static X-Api-Key on /novel/* and /dochub/* while allowing /health and OPTIONS', async () => {
  const { env } = makeFixture();

  const health = await worker.fetch(new Request('https://novel.worker.test/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const preflight = await worker.fetch(new Request('https://novel.worker.test/novel/books', { method: 'OPTIONS' }), env);
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers') || '', /X-Api-Key/);

  const missingKey = await worker.fetch(authedRequest('/novel/books', { apiKey: null }), env);
  assert.equal(missingKey.status, 401);
  assert.equal((await missingKey.json()).error.code, 'UNAUTHORIZED');

  const wrongKey = await worker.fetch(authedRequest('/novel/books', { apiKey: 'wrong-key' }), env);
  assert.equal(wrongKey.status, 401);

  const serverUnconfigured = await worker.fetch(authedRequest('/novel/books'), { ...env, NOVEL_API_KEY: '' });
  assert.equal(serverUnconfigured.status, 503);
  assert.equal((await serverUnconfigured.json()).error.code, 'API_KEY_NOT_CONFIGURED');

  const unauthDocHub = await worker.fetch(authedRequest('/dochub/v1/device/me', { apiKey: null }), env);
  assert.equal(unauthDocHub.status, 401);
});

test('Worker serves bookshelf, paginated asc/desc chapters, verified R2 chapter JSON, and CSP-locked HTML', async () => {
  const { env, state } = makeFixture();

  const booksRes = await worker.fetch(authedRequest('/novel/books'), env);
  assert.equal(booksRes.status, 200);
  const booksJson = await booksRes.json();
  assert.equal(booksJson.books.length, 1);
  assert.equal(booksJson.books[0].book_id, 'demo-book');
  assert.equal(booksJson.books[0].chapter_count, 3);

  const chDescRes = await worker.fetch(authedRequest('/novel/books/demo-book/chapters?offset=0&limit=2&order=desc'), env);
  assert.equal(chDescRes.status, 200);
  const chDesc = await chDescRes.json();
  assert.deepEqual(chDesc.chapters.map((c) => c.chapter_number), [3, 2]);
  assert.equal(chDesc.total_chapters, 3);
  assert.equal(chDesc.volumes.length, 1);

  const chRes = await worker.fetch(authedRequest('/novel/books/demo-book/chapter/2'), env);
  assert.equal(chRes.status, 200);
  const ch = await chRes.json();
  assert.equal(ch.chapter, 2);
  assert.equal(ch.prev_chapter, 1);
  assert.equal(ch.next_chapter, 3);
  assert.equal(ch.verses.length, 3);
  assert.equal(ch.verses[0].kind, 'heading');
  assert.equal(ch.verses[1].verse, 1);

  const htmlRes = await worker.fetch(authedRequest('/novel/read?book=demo-book&chapter=1'), env);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('Content-Security-Policy') || '', /default-src 'none'/);
  const html = await htmlRes.text();
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  // Tampered R2 bytes must fail SHA-256 validation with 502
  state.tamperR2 = true;
  const badRes = await worker.fetch(authedRequest('/novel/books/demo-book/chapter/1'), env);
  assert.equal(badRes.status, 502);
  assert.equal((await badRes.json()).error.code, 'NOVEL_INTEGRITY_ERROR');
});

test('DocHub proxy enforces X-Api-Key, strips X-Api-Key upstream, and validates route allowlist', async () => {
  const { env } = makeFixture();
  assert.equal(validateDocHubBaseUrl('https://api.dochub.test/'), 'https://api.dochub.test');
  assert.equal(validateDocHubBaseUrl('http://api.dochub.test'), null);

  const forwarded = [];
  const res = await handleDocHubProxyRequest(
    authedRequest('/dochub/v1/entries', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-1', 'Idempotency-Key': 'k1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'clip' }),
    }),
    env,
    {
      fetchImpl: async (url, init) => {
        forwarded.push({ url, headers: Object.fromEntries(init.headers.entries()) });
        return new Response(JSON.stringify({ entryId: 'e1', syncStatus: 'queued' }), { status: 202 });
      },
    },
  );
  assert.equal(res.status, 202);
  assert.equal(forwarded[0].url, 'https://api.dochub.test/v1/entries');
  assert.equal(forwarded[0].headers['x-api-key'], undefined);
  assert.equal(forwarded[0].headers['x-project-key'], 'rokid-ink-novel');
  assert.equal(forwarded[0].headers.authorization, 'Bearer tok-1');

  const disallowed = await worker.fetch(authedRequest('/dochub/v1/admin', { method: 'POST' }), env);
  assert.equal(disallowed.status, 404);
});
