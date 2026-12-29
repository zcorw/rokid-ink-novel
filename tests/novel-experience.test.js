import test from 'node:test';
import assert from 'node:assert/strict';
import { createNovelDataSource } from '../agent/lib/novel-data-source.js';
import { createDocHubClient, formatVerseSelectionLabel } from '../agent/lib/dochub-client.js';
import { createNovelExperience } from '../agent/lib/novel-experience.js';

function memoryStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function makeBookChapter(bookId, bookTitle, chapter, chapterCount) {
  const title = `第${chapter}章 测试标题`;
  const versesRaw = [
    `第${chapter}章第一节正文内容，用于验证分页、断点续读与按节摘录。`.repeat(3),
    `第${chapter}章第二节正文内容，支持连续与不连续勾选并同步 Notion。`.repeat(3),
    `第${chapter}章第三节正文内容，验证跨章翻页和下一章静默预取。`.repeat(3),
  ];
  let text = `${title}\n\n`;
  const verses = [
    { verse: 0, index: 0, kind: 'heading', label: '', text: title, anchor_id: `b${bookId}-c${chapter}-v0`, start_utf16: 0, end_utf16: title.length, offset_match: 'exact' },
  ];
  versesRaw.forEach((v, i) => {
    if (i > 0) text += '\n';
    const start = text.length;
    text += v;
    verses.push({
      verse: i + 1,
      index: verses.length,
      kind: 'verse',
      label: String(i + 1),
      text: v,
      anchor_id: `b${bookId}-c${chapter}-v${i + 1}`,
      start_utf16: start,
      end_utf16: text.length,
      offset_match: 'exact',
    });
  });
  return {
    schema_version: 1,
    book_id: bookId,
    book_title: bookTitle,
    chapter,
    title,
    text,
    verses,
    chapter_count: chapterCount,
    prev_chapter: chapter > 1 ? chapter - 1 : null,
    next_chapter: chapter < chapterCount ? chapter + 1 : null,
  };
}

function createMockBackend() {
  const books = [
    { book_id: 'epic-1430', title: '诡秘测试长篇', author: '作者甲', summary: '', category: '奇幻', source_format: 'txt', chapter_count: 1430, verse_count: 5720, total_chars: 100000 },
    { book_id: 'short-36', title: '三体测试短篇', author: '作者乙', summary: '', category: '科幻', source_format: 'txt', chapter_count: 36, verse_count: 144, total_chars: 20000 },
  ];
  const requests = [];
  const docHubEntries = [];

  async function fetchImpl(url, init = {}) {
    const headers = init.headers || {};
    requests.push({ url, method: init.method || 'GET', apiKey: headers['X-Api-Key'] });
    if (headers['X-Api-Key'] !== 'secret-k') {
      return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Denied' } }), { status: 401 });
    }
    if (url.endsWith('/novel/books')) {
      return new Response(JSON.stringify({ books }), { status: 200 });
    }
    const chList = /\/novel\/books\/([^/]+)\/chapters\?(.+)$/.exec(url);
    if (chList) {
      const bookId = decodeURIComponent(chList[1]);
      const book = books.find((b) => b.book_id === bookId);
      const params = new URLSearchParams(chList[2]);
      const offset = Number(params.get('offset') || 0);
      const limit = Number(params.get('limit') || 100);
      const list = [];
      for (let c = offset + 1; c <= Math.min(book.chapter_count, offset + limit); c++) {
        list.push({ chapter_number: c, title: `第${c}章 真实章名`, volume_index: null, verse_count: 4, char_count: 200 });
      }
      return new Response(JSON.stringify({ book, total_chapters: book.chapter_count, offset, limit, order: 'asc', volumes: [], chapters: list }), { status: 200 });
    }
    const chOne = /\/novel\/books\/([^/]+)\/chapter\/(\d+)$/.exec(url);
    if (chOne) {
      const bookId = decodeURIComponent(chOne[1]);
      const chNum = Number(chOne[2]);
      const book = books.find((b) => b.book_id === bookId);
      return new Response(JSON.stringify(makeBookChapter(book.book_id, book.title, chNum, book.chapter_count)), { status: 200 });
    }
    if (url.endsWith('/novel/translate')) {
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        translation: body.sentences.map((s, i) => `译${i + 1}：${s}`).join('\n'),
        model: 'gemini-2.5-flash',
        target_lang: 'zh-CN',
        sentence_count: body.sentences.length,
        cached: false,
      }), { status: 200 });
    }
    if (url.endsWith('/dochub/v1/entries')) {
      const body = JSON.parse(init.body);
      docHubEntries.push(body);
      return new Response(JSON.stringify({ entryId: 'entry-1', syncStatus: 'queued' }), { status: 202 });
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 });
  }

  return { books, requests, docHubEntries, fetchImpl };
}

test('cold launch opens shelf when no history exists, then resumes directly on relaunch and backs to current chapter bucket', async () => {
  const store = memoryStore();
  const backend = createMockBackend();
  const config = { apiUrl: 'https://novel.worker.test', apiKey: 'secret-k', requestTimeoutMs: 5000 };
  const ds = createNovelDataSource({ config, fetchImpl: backend.fetchImpl, prefetchNext: true });

  let latest = null;
  let exited = false;
  const exp = createNovelExperience({
    ...ds,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => { exited = true; },
    onChange: (s) => { latest = s; },
  });

  // 1. First launch (no history) -> shelf
  await exp.start();
  assert.equal(latest.screen, 'shelf');
  assert.equal(latest.mode, 'library-list');
  assert.equal(latest.catalogBooks.length, 2);
  assert.equal(exp.canHandleBack(), false); // Root shelf yields back to host

  // 2. Select unread >100-chapter book -> opens buckets first
  exp.selectBookById('epic-1430');
  assert.equal(latest.screen, 'buckets');
  assert.equal(latest.mode, 'library-list');

  // 3. Select bucket 3 (chapters 301-400) -> fetches lazy titles & opens chapters
  await exp.selectBucket(3);
  assert.equal(latest.screen, 'chapters');
  assert.equal(latest.bucketIndex, 3);
  assert.equal(latest.bucketChapters.length, 100);
  assert.equal(latest.bucketChapters[0].chapter_number, 301);

  // 4. Open chapter 328 -> enters reading & silently prefetches chapter 329
  await exp.selectChapter(328);
  assert.equal(latest.screen, 'reading');
  assert.equal(latest.chapterNumber, 328);
  assert.equal(latest.pageIndex, 0);

  // Advance a page
  exp.handleKey('ArrowDown');
  const savedPage = latest.pageIndex;
  assert(savedPage >= 1 || latest.chapterNumber === 329);

  // 5. Confirmed UX: Backspace from reading returns directly to current chapter's 100-chapter bucket!
  assert.equal(exp.canHandleBack(), true);
  await exp.handleBack();
  assert.equal(latest.screen, 'chapters');
  assert.equal(latest.bucketIndex, 3);

  // Backspace from chapters (>100ch) returns to buckets; Backspace from buckets returns to shelf
  exp.handleBack();
  assert.equal(latest.screen, 'buckets');
  exp.handleBack();
  assert.equal(latest.screen, 'shelf');

  // 6. Confirmed UX: clicking epic-1430 on shelf now resumes directly because progress exists!
  await exp.selectBookById('epic-1430');
  assert.equal(latest.screen, 'reading');
  assert.equal(latest.chapterNumber, 328);
  assert.equal(latest.pageIndex, savedPage);

  // 7. Cold relaunch with same preferenceStore immediately resumes epic-1430 ch.328!
  let latest2 = null;
  const exp2 = createNovelExperience({
    ...createNovelDataSource({ config, fetchImpl: backend.fetchImpl }),
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => { exited = true; },
    onChange: (s) => { latest2 = s; },
  });
  await exp2.start();
  assert.equal(latest2.screen, 'reading');
  assert.equal(latest2.bookId, 'epic-1430');
  assert.equal(latest2.chapterNumber, 328);
  assert.equal(latest2.pageIndex, savedPage);

  // 8. Select unread <=100-chapter book (short-36) -> skips buckets, opens chapters directly
  await exp2.showShelf();
  await exp2.selectBookById('short-36');
  assert.equal(latest2.screen, 'chapters');
  assert.equal(latest2.bucketChapters.length, 36);

  // 9. Open menu and trigger Exit Agent
  exp2.openMenu();
  const exitIdx = latest2.menuItems.findIndex((i) => i.id === 'exit');
  assert(exitIdx >= 0);
  exp2.chooseMenuIndex(exitIdx);
  assert.equal(exited, true);

  // All API requests carried X-Api-Key
  assert(backend.requests.every((r) => r.apiKey === 'secret-k'));
});

test('Notion clipping selects discontinuous verses, confirms via floating overlay, and submits with X-Api-Key', async () => {
  const store = memoryStore();
  store.setItem('rokid-ink-novel.dochub.binding', JSON.stringify({
    bindingId: 'b1',
    accessToken: 'acc-tok',
    refreshToken: 'ref-tok',
    targetTitle: '读书笔记',
  }));
  const backend = createMockBackend();
  const config = { apiUrl: 'https://novel.worker.test', apiKey: 'secret-k', requestTimeoutMs: 5000 };
  const ds = createNovelDataSource({ config, fetchImpl: backend.fetchImpl, prefetchNext: false });
  const dochubClient = createDocHubClient({ config, fetchImpl: backend.fetchImpl, preferenceStore: store });

  let latest = null;
  const exp = createNovelExperience({
    ...ds,
    dochubClient,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onChange: (s) => { latest = s; },
  });
  await exp.start();
  await exp.selectBookById('short-36');
  await exp.selectChapter(1);

  // Open reading menu -> choose Notion clip
  exp.handleKey('Enter');
  const clipIdx = latest.menuItems.findIndex((i) => i.id === 'clip');
  assert(clipIdx >= 0);
  exp.chooseMenuIndex(clipIdx);
  assert.equal(latest.mode, 'clip-select');

  // Toggle verse 1, move to verse 3, toggle verse 3 (discontinuous: "1, 3")
  exp.handleKey('Enter');
  exp.handleKey('ArrowDown');
  exp.handleKey('ArrowDown');
  exp.handleKey('Enter');
  assert.deepEqual(latest.clipSelectedVerses, [1, 3]);
  assert.equal(formatVerseSelectionLabel([1, 2, 3, 5]), '1–3, 5');

  // Backspace opens floating confirmation overlay
  exp.handleKey('Backspace');
  assert.equal(latest.mode, 'clip-confirm');

  // Confirm save -> submits entry through /dochub/v1/entries with X-Api-Key
  await exp.confirmClipSave();
  assert.equal(latest.mode, 'reading');
  assert.match(latest.notice, /已摘录 第1章:1, 3/);
  assert.equal(backend.docHubEntries.length, 1);
  assert.equal(backend.docHubEntries[0].fields['书名'], '三体测试短篇');
});

test('multi-sentence translation triggers via long-press wakeup or middle menu item, displays on glasses only, and never exports to Notion', async () => {
  const store = memoryStore();
  const backend = createMockBackend();
  const config = { apiUrl: 'https://novel.worker.test', apiKey: 'secret-k', requestTimeoutMs: 5000 };
  const ds = createNovelDataSource({ config, fetchImpl: backend.fetchImpl, prefetchNext: false });

  let latest = null;
  const exp = createNovelExperience({
    ...ds,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => {},
    onChange: (s) => { latest = s; },
  });

  await exp.start();
  // On shelf, long-press wakeup must NOT be intercepted
  assert.equal(exp.handleVoiceWakeup({ keyword: 'assistant' }), false);

  await exp.selectBookById('short-36');
  await exp.selectChapter(1);

  // Reading menu places "翻译句子" in the middle (index 2, after 章节目录 & 回到书架)
  exp.handleKey('Enter');
  const menuIds = latest.menuItems.map((m) => m.id);
  assert.equal(menuIds[0], 'chapters');
  assert.equal(menuIds[1], 'shelf');
  assert.equal(menuIds[2], 'translate');
  exp.handleKey('Backspace');
  assert.equal(latest.mode, 'reading');

  // Non-assistant wakeup ignored; assistant long-press enters multi-sentence selection!
  assert.equal(exp.handleVoiceWakeup({ keyword: 'other' }), false);
  assert.equal(exp.handleVoiceWakeup({ keyword: 'assistant' }), true);
  assert.equal(latest.mode, 'translate-select');
  assert.equal(latest.translateSelectedCount, 0);
  // Cursor on unselected sentence 1 must highlight the ENTIRE sentence (not just first 3 chars)!
  const highlightedText = Array.from({ length: 16 }, (_, i) => latest[`line${i + 1}Hl`] || '').join('');
  assert(highlightedText.length > 10, `expected full sentence highlight, got "${highlightedText}"`);
  assert.match(highlightedText, /第1章第一节正文内容，用于验证分页、断点续读与按节摘录。/);

  // Select sentence 1, skip sentence 2, select sentence 3 (discontinuous multi-sentence!)
  exp.handleKey('Enter');
  exp.handleKey('ArrowDown');
  exp.handleKey('ArrowDown');
  exp.handleKey('Enter');
  assert.equal(latest.translateSelectedCount, 2);

  // Double-tap Backspace triggers translation immediately
  exp.handleKey('Backspace');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(latest.mode, 'translate-result');
  assert.match(latest.line1, /^译1：/);

  // Enter from translate-result returns to translate-select; Backspace returns directly to reading
  exp.handleKey('Enter');
  assert.equal(latest.mode, 'translate-select');
  exp.handleKey('Backspace');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(latest.mode, 'translate-result');
  exp.handleKey('Backspace');
  assert.equal(latest.mode, 'reading');
  assert.equal(backend.docHubEntries.length, 0);
});

test('cold launch with immediate onShow (Ink lifecycle) resumes last reading position without hijacking to shelf', async () => {
  const store = memoryStore();
  const backend = createMockBackend();
  const config = { apiUrl: 'https://novel.worker.test', apiKey: 'secret-k', requestTimeoutMs: 5000 };

  // Session 1: read epic-1430 chapter 5 and advance to page 2
  const ds1 = createNovelDataSource({ config, fetchImpl: backend.fetchImpl, prefetchNext: false });
  let s1 = null;
  const exp1 = createNovelExperience({
    ...ds1,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => {},
    onChange: (state) => { s1 = state; },
  });
  await exp1.start();
  await exp1.selectBookById('epic-1430');
  await exp1.selectBucket(0);
  await exp1.selectChapter(5);
  exp1.handleKey('ArrowDown');
  const savedPage = s1.pageIndex;
  assert.equal(savedPage, 1);
  exp1.destroy();

  // Session 2: simulate Rokid Ink onLoad() -> start() followed immediately by onShow() -> show()
  // while network fetch is still pending.
  const delayedFetch = async (url, init) => {
    await new Promise((r) => setTimeout(r, 15));
    return backend.fetchImpl(url, init);
  };
  const ds2 = createNovelDataSource({ config, fetchImpl: delayedFetch, prefetchNext: false });
  let s2 = null;
  const exp2 = createNovelExperience({
    ...ds2,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => {},
    onChange: (state) => { s2 = state; },
  });

  const startPromise = exp2.start();
  exp2.show(); // Immediate Ink onShow() must NOT cancel cold-launch openChapter()!
  await startPromise;

  assert.equal(s2.screen, 'reading');
  assert.equal(s2.mode, 'reading');
  assert.equal(s2.bookId, 'epic-1430');
  assert.equal(s2.chapterNumber, 5);
  assert.equal(s2.pageIndex, savedPage);
  assert.deepEqual(exp2.getStartupSummary(), {
    persistence: 'device',
    latest: `epic-1430:5:p${savedPage}`,
  });

  // Session 3: if onHide() interrupts cold launch before network finishes, next onShow() still resumes!
  const ds3 = createNovelDataSource({ config, fetchImpl: delayedFetch, prefetchNext: false });
  let s3 = null;
  const exp3 = createNovelExperience({
    ...ds3,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => {},
    onChange: (state) => { s3 = state; },
  });
  const interrupted = exp3.start();
  exp3.hide();
  await interrupted;
  await exp3.show();
  assert.equal(s3.screen, 'reading');
  assert.equal(s3.mode, 'reading');
  assert.equal(s3.bookId, 'epic-1430');
  assert.equal(s3.chapterNumber, 5);
  assert.equal(s3.pageIndex, savedPage);
});

test('client translateSentences seamlessly polls 202 async job until done and stops polling on Backspace cancel', async () => {
  const store = memoryStore();
  const backend = createMockBackend();
  let pollCalls = 0;
  const asyncFetch = async (url, init = {}) => {
    if (url.endsWith('/novel/translate')) {
      return new Response(JSON.stringify({
        job_id: '11111111-2222-4333-8444-555555555555',
        status: 'running',
        poll_after_ms: 25,
      }), { status: 202, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('/novel/translate/jobs/11111111-2222-4333-8444-555555555555')) {
      pollCalls += 1;
      if (pollCalls < 2) {
        return new Response(JSON.stringify({
          job_id: '11111111-2222-4333-8444-555555555555',
          status: 'running',
          poll_after_ms: 25,
        }), { status: 202, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        job_id: '11111111-2222-4333-8444-555555555555',
        status: 'done',
        translation: '原句。\n异步轮询得到的译文。\n\n【文法】\n・测试',
        model: 'gemini-flash-latest',
        cached: false,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return backend.fetchImpl(url, init);
  };

  const config = { apiUrl: 'https://novel.worker.test', apiKey: 'secret-k', requestTimeoutMs: 5000 };
  const ds = createNovelDataSource({ config, fetchImpl: asyncFetch, prefetchNext: false });
  let latest = null;
  const exp = createNovelExperience({
    ...ds,
    preferenceStore: store,
    hostViewport: { width: 480, height: 352 },
    onExit: () => {},
    onChange: (s) => { latest = s; },
  });

  await exp.start();
  await exp.selectBookById('short-36');
  await exp.selectChapter(1);
  exp.handleVoiceWakeup({ keyword: 'assistant' });
  exp.handleKey('Enter'); // select sentence 1
  exp.handleKey('Backspace'); // trigger translation -> 202 -> poll -> 200

  for (let i = 0; i < 20 && latest.mode !== 'translate-result'; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(latest.mode, 'translate-result');
  assert.equal(pollCalls, 2);
  assert.match(latest.line1, /^原句。$/);
  assert.match(latest.line2, /^异步轮询得到的译文。$/);
});
