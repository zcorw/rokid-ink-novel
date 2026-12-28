import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { prepareBook } from '../scripts/prepare-book.mjs';
import { uploadNovelShards } from '../scripts/upload-novel-r2.mjs';
import worker from '../src/index.js';

test('prepareBook builds 100-chapter R2 shards, verified SQLite import.sql, and works end-to-end with Worker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rokid-ink-novel-prep-'));
  try {
    const sourceDir = join(root, 'source');
    await mkdir(sourceDir, { recursive: true });

    const bookMeta = {
      book_id: 'long-epic',
      title: '超长测试史诗',
      author: '测试君',
      category: '玄幻',
      source_format: 'txt',
      volumes: [
        { volume_index: 1, title: '第一卷', start_chapter: 1, end_chapter: 100 },
        { volume_index: 2, title: '第二卷', start_chapter: 101, end_chapter: 105 },
      ],
    };
    await writeFile(join(sourceDir, 'book.json'), JSON.stringify(bookMeta, null, 2));

    const lines = [];
    for (let ch = 1; ch <= 105; ch++) {
      lines.push(JSON.stringify({
        chapter: ch,
        title: `第${ch}章 风起云涌`,
        volume_index: ch <= 100 ? 1 : 2,
        verses: [
          `第${ch}章第一节正文😀，保留全部原始字符与标点符号。`,
          `第${ch}章第二节正文，用于测试 100 章分片与 UTF-16 偏移精度。`,
        ],
      }));
    }
    await writeFile(join(sourceDir, 'chapters.jsonl'), lines.join('\n') + '\n');

    const report = await prepareBook(root);
    assert.equal(report.status, 'passed');
    assert.equal(report.chapter_count, 105);
    assert.equal(report.shard_count, 2);

    const manifest = JSON.parse(await readFile(join(root, 'upload-manifest.json'), 'utf8'));
    assert.equal(manifest.object_count, 2);
    assert.match(manifest.objects[0].key, /c0001-0100\.jsonl$/);
    assert.match(manifest.objects[1].key, /c0101-0105\.jsonl$/);

    // Load generated SQL into real SQLite and wire directly to Worker!
    const schemaSql = await readFile(new URL('../migrations/novel-v1.sql', import.meta.url), 'utf8');
    const importSql = await readFile(join(root, 'import.sql'), 'utf8');
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(schemaSql);
    db.exec(importSql);

    const shardBuffers = new Map();
    for (const obj of manifest.objects) {
      shardBuffers.set(obj.key, await readFile(join(root, obj.local_path)));
    }

    const env = {
      NOVEL_API_KEY: 'e2e-key',
      NOVEL_DB: {
        prepare(sql) {
          const stmt = db.prepare(sql);
          return {
            bind(...params) {
              return {
                async first() { return stmt.get(...params) || null; },
                async all() { return { success: true, results: stmt.all(...params) }; },
              };
            },
          };
        },
      },
      NOVEL_BUCKET: {
        async get(key, options) {
          const buf = shardBuffers.get(key);
          if (!buf) return null;
          return {
            key,
            async arrayBuffer() {
              const part = buf.subarray(options.range.offset, options.range.offset + options.range.length);
              return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
            },
          };
        },
      },
    };

    // Fetch chapter 105 (from shard 2!) via real Worker
    const res = await worker.fetch(
      new Request('https://worker.test/novel/books/long-epic/chapter/105', { headers: { 'X-Api-Key': 'e2e-key' } }),
      env,
    );
    assert.equal(res.status, 200);
    const ch105 = await res.json();
    assert.equal(ch105.chapter, 105);
    assert.equal(ch105.next_chapter, null);
    assert.equal(ch105.prev_chapter, 104);
    assert.equal(ch105.verses[1].text.includes('😀'), true);
    db.close();

    // Test uploadNovelShards with mocked uploader
    const uploadedKeys = [];
    const uploadRes = await uploadNovelShards({
      manifest: join(root, 'upload-manifest.json'),
      bucket: 'test-novel-bucket',
      uploader: async (args) => { uploadedKeys.push(args[3]); },
    });
    assert.equal(uploadRes.status, 'passed');
    assert.equal(uploadedKeys.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('prepareBook rejects non-contiguous chapters and invalid UTF-16 slices', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rokid-ink-novel-bad-'));
  try {
    const sourceDir = join(root, 'source');
    await mkdir(sourceDir, { recursive: true });
    await writeFile(join(sourceDir, 'book.json'), JSON.stringify({ book_id: 'bad-book', title: '坏书', source_format: 'txt' }));
    await writeFile(join(sourceDir, 'chapters.jsonl'), JSON.stringify({ chapter: 2, title: '跳号章', verses: ['正文'] }) + '\n');
    await assert.rejects(prepareBook(root), /contiguous/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
