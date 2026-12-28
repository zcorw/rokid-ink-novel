import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { prepareAgent } from './prepare-agent.mjs';

await prepareAgent({
  allowLocalPreview: true,
  overrideConfig: {
    apiUrl: 'https://preview.local.invalid',
    apiKey: 'preview-local-key',
    dochubProjectKey: 'rokid-ink-novel',
    requestTimeoutMs: 10000,
  },
});

const agentRoot = resolve('agent');
const inkRoot = resolve('node_modules/@yodaos-pkg/ink');

async function bundle(directory = agentRoot, prefix = '') {
  const files = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix + entry.name;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) Object.assign(files, await bundle(path, relative + '/'));
    else if (/\.(ink|js|json|md|wxss|wxml)$/.test(entry.name)) files[relative] = await readFile(path, 'utf8');
  }
  return files;
}

const MOCK_BOOKS = [
  { book_id: 'lord-demo', title: '雾港星纪（长篇示例）', author: '示例作者', summary: '', category: '科幻', source_format: 'txt', chapter_count: 1430, verse_count: 5720, total_chars: 280000 },
  { book_id: 'short-demo', title: '白塔邮局（短篇示例）', author: '示例作者', summary: '', category: '悬疑', source_format: 'txt', chapter_count: 36, verse_count: 144, total_chars: 18000 },
];

function mockChapterPayload(bookId, ch) {
  const book = MOCK_BOOKS.find((b) => b.book_id === bookId) || MOCK_BOOKS[0];
  const title = `第${ch}章 示例章节`;
  const v1 = `这是《${book.title}》第 ${ch} 章第 1 节正文内容，用于本地原生 Ink 预览。`;
  const v2 = '支持上下滑跨章翻页、单击打开菜单（章节目录/书架/按节摘录/视窗设置/退出）以及双击直接返回当前章所在 100 章目录。';
  const v3 = '在长篇小说（>100章）中，书架点击未读书籍先进入 4 列 100 章/桶目录；点击已有进度的书直接续读。';
  const text = `${title}\n\n${v1}\n${v2}\n${v3}`;
  const p1 = title.length + 2;
  const p2 = p1 + v1.length + 1;
  const p3 = p2 + v2.length + 1;
  return {
    schema_version: 1,
    book_id: book.book_id,
    book_title: book.title,
    chapter: ch,
    title,
    text,
    chapter_count: book.chapter_count,
    prev_chapter: ch > 1 ? ch - 1 : null,
    next_chapter: ch < book.chapter_count ? ch + 1 : null,
    verses: [
      { verse: 0, index: 0, kind: 'heading', label: '', text: title, anchor_id: `b${book.book_id}-c${ch}-v0`, start_utf16: 0, end_utf16: title.length, offset_match: 'exact' },
      { verse: 1, index: 1, kind: 'verse', label: '1', text: v1, anchor_id: `b${book.book_id}-c${ch}-v1`, start_utf16: p1, end_utf16: p1 + v1.length, offset_match: 'exact' },
      { verse: 2, index: 2, kind: 'verse', label: '2', text: v2, anchor_id: `b${book.book_id}-c${ch}-v2`, start_utf16: p2, end_utf16: p2 + v2.length, offset_match: 'exact' },
      { verse: 3, index: 3, kind: 'verse', label: '3', text: v3, anchor_id: `b${book.book_id}-c${ch}-v3`, start_utf16: p3, end_utf16: text.length, offset_match: 'exact' },
    ],
  };
}

const mime = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json' };

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1:4174');
    if (url.pathname === '/bundle') {
      const files = await bundle();
      // Point preview config to local mock API on this loopback server via injected fetch wrapper
      files['generated/config.js'] = `export default ${JSON.stringify({
        apiUrl: 'https://preview.local',
        apiKey: 'preview-local-key',
        dochubProjectKey: 'rokid-ink-novel',
        requestTimeoutMs: 10000,
      })};\n`;
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(files));
      return;
    }
    if (url.pathname === '/mock/novel/translate' && request.method === 'POST') {
      const chunks = [];
      for await (const c of request) chunks.push(c);
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const sentences = Array.isArray(parsed.sentences) ? parsed.sentences : [];
      const translation = sentences.map((s, i) => `【模拟译文 ${i + 1}】${s}`).join('\n');
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ translation, model: 'gemini-2.5-flash', target_lang: 'zh-CN', sentence_count: sentences.length, cached: false }));
      return;
    }
    if (url.pathname === '/mock/novel/books') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ books: MOCK_BOOKS }));
      return;
    }
    const chList = /^\/mock\/novel\/books\/([^/]+)\/chapters$/.exec(url.pathname);
    if (chList) {
      const book = MOCK_BOOKS.find((b) => b.book_id === chList[1]) || MOCK_BOOKS[0];
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 100);
      const chapters = [];
      for (let c = offset + 1; c <= Math.min(book.chapter_count, offset + limit); c++) {
        chapters.push({ chapter_number: c, title: `第${c}章 雾港纪事`, volume_index: null, verse_count: 4, char_count: 180 });
      }
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ book, total_chapters: book.chapter_count, offset, limit, order: 'asc', volumes: [], chapters }));
      return;
    }
    const chOne = /^\/mock\/novel\/books\/([^/]+)\/chapter\/(\d+)$/.exec(url.pathname);
    if (chOne) {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(mockChapterPayload(chOne[1], Number(chOne[2]))));
      return;
    }

    let path;
    if (url.pathname === '/') path = resolve('preview/agent.html');
    else if (url.pathname.startsWith('/runtime/')) {
      path = resolve(inkRoot, decodeURIComponent(url.pathname.slice('/runtime/'.length)));
      if (!path.startsWith(inkRoot + sep)) throw new Error('Invalid path');
    } else {
      response.writeHead(404);
      response.end();
      return;
    }
    const bytes = await readFile(path);
    response.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(bytes);
  } catch {
    response.writeHead(404);
    response.end('Not found');
  }
}).listen(4174, '127.0.0.1', () => {
  console.log('Native Ink preview: http://127.0.0.1:4174 (loopback only; Ctrl+C to stop)');
});
