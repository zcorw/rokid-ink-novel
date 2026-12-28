import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

test('migrations/novel-v1.sql initializes cleanly and enforces schema & foreign keys', async () => {
  const sql = await readFile(new URL('../migrations/novel-v1.sql', import.meta.url), 'utf8');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(sql);

  const hash = 'a'.repeat(64);
  db.prepare(`
    INSERT INTO novels (
      book_id, title, author, summary, category, source_format, source_hash,
      chapter_count, verse_count, total_chars, object_prefix, published, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'three-body', '三体', '刘慈欣', '科幻小说', '科幻', 'txt', hash,
    1, 2, 40, `novels/v1/three-body/${hash.slice(0, 16)}`, 1, 0, 1700000000000, 1700000000000,
  );

  db.prepare(`
    INSERT INTO novel_chapters (
      book_id, chapter_number, title, volume_index, verse_count, char_count,
      object_key, object_offset, object_bytes, object_sha256
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'three-body', 1, '第1章 科学边界', null, 2, 40,
    `novels/v1/three-body/${hash.slice(0, 16)}/c0001-0100.jsonl`, 0, 256, 'b'.repeat(64),
  );

  const fkIssues = db.prepare('PRAGMA foreign_key_check;').all();
  assert.deepEqual(fkIssues, []);

  // Invalid book_id must fail CHECK constraint
  assert.throws(() => {
    db.prepare(`
      INSERT INTO novels (
        book_id, title, source_format, source_hash, chapter_count, verse_count,
        total_chars, object_prefix, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('../bad', 'Bad', 'txt', hash, 1, 1, 10, 'novels/v1/bad/1234', 0, 0);
  });

  // Orphan chapter must fail foreign key constraint
  assert.throws(() => {
    db.prepare(`
      INSERT INTO novel_chapters (
        book_id, chapter_number, title, verse_count, char_count,
        object_key, object_offset, object_bytes, object_sha256
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run('missing-book', 1, 'Ch1', 1, 10, 'k', 0, 10, 'c'.repeat(64));
  });

  db.close();
});
