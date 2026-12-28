import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildAnnotatedPages, isValidUtf16Range } from '../agent/lib/ink-pager.js';
import { BOOK_ID_PATTERN } from '../src/novel.js';

export const SHARD_SIZE = 100;
const SHORT_CHAPTER_WARN = 30;
const LONG_CHAPTER_WARN = 30000;

function sha256(input) {
  return createHash('sha256').update(input).digest('hex');
}

function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function pad4(n) {
  return String(n).padStart(4, '0');
}

function normalizeChapterInput(raw, bookMeta, sourceHash) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Every line in chapters.jsonl must be a JSON object');
  }
  const chapter = raw.chapter;
  if (!Number.isSafeInteger(chapter) || chapter < 1) {
    throw new Error(`Invalid chapter number: ${chapter}`);
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) throw new Error(`Chapter ${chapter} is missing a non-empty title`);

  const volumeIndex = raw.volume_index == null ? null : raw.volume_index;
  if (volumeIndex !== null && (!Number.isSafeInteger(volumeIndex) || volumeIndex < 1)) {
    throw new Error(`Chapter ${chapter} has invalid volume_index`);
  }

  if (!Array.isArray(raw.verses) || raw.verses.length === 0) {
    throw new Error(`Chapter ${chapter} must contain a non-empty verses array`);
  }

  let text = '';
  const verses = [];

  // Mode A: Concise string array ["verse 1 text", "verse 2 text", ...]
  if (typeof raw.verses[0] === 'string') {
    const includeHeading = raw.include_heading !== false;
    if (includeHeading) {
      const start = 0;
      text += title;
      verses.push({
        verse: 0,
        index: 0,
        kind: 'heading',
        label: '',
        text: title,
        anchor_id: `b${bookMeta.book_id}-c${chapter}-v0`,
        start_utf16: start,
        end_utf16: text.length,
        offset_match: 'exact',
      });
      text += '\n\n';
    }
    raw.verses.forEach((vText, idx) => {
      if (typeof vText !== 'string' || !vText.trim().length) {
        throw new Error(`Chapter ${chapter} verse ${idx + 1} must be a non-empty string`);
      }
      if (idx > 0) text += '\n';
      const start = text.length;
      text += vText;
      const verseNum = idx + 1;
      verses.push({
        verse: verseNum,
        index: verses.length,
        kind: 'verse',
        label: String(verseNum),
        text: vText,
        anchor_id: `b${bookMeta.book_id}-c${chapter}-v${verseNum}`,
        start_utf16: start,
        end_utf16: text.length,
        offset_match: 'exact',
      });
    });
  } else {
    // Mode B: Explicit structured chapter with text + verses objects
    if (typeof raw.text !== 'string' || !raw.text.length) {
      throw new Error(`Chapter ${chapter} structured input must include non-empty text`);
    }
    text = raw.text;
    let prevVerse = -1;
    let prevEnd = 0;
    raw.verses.forEach((item, idx) => {
      if (!item || typeof item !== 'object') throw new Error(`Chapter ${chapter} verse entry #${idx} must be an object`);
      const vNum = item.verse;
      if (!Number.isSafeInteger(vNum) || vNum < 0 || vNum <= prevVerse) {
        throw new Error(`Chapter ${chapter} verse numbers must be strictly ascending`);
      }
      const kind = item.kind || (vNum === 0 ? 'heading' : 'verse');
      if (!['heading', 'verse'].includes(kind) || ((vNum === 0) !== (kind === 'heading'))) {
        throw new Error(`Chapter ${chapter} verse ${vNum} has invalid kind ${kind}`);
      }
      if (typeof item.text !== 'string' || !item.text.length) {
        throw new Error(`Chapter ${chapter} verse ${vNum} text is empty`);
      }
      const range = { start_utf16: item.start_utf16, end_utf16: item.end_utf16 };
      if (!isValidUtf16Range(text, range) || range.start_utf16 < prevEnd || range.end_utf16 <= range.start_utf16) {
        throw new Error(`Chapter ${chapter} verse ${vNum} has invalid or overlapping UTF-16 range`);
      }
      const match = item.offset_match || 'exact';
      if (match === 'exact' && text.slice(range.start_utf16, range.end_utf16) !== item.text) {
        throw new Error(`Chapter ${chapter} verse ${vNum} exact UTF-16 slice mismatch`);
      }
      verses.push({
        verse: vNum,
        index: idx,
        kind,
        label: vNum > 0 ? String(vNum) : '',
        text: item.text,
        anchor_id: `b${bookMeta.book_id}-c${chapter}-v${vNum}`,
        start_utf16: range.start_utf16,
        end_utf16: range.end_utf16,
        offset_match: match,
      });
      prevVerse = vNum;
      prevEnd = range.end_utf16;
    });
  }

  if (!verses.some((v) => v.verse >= 1)) {
    throw new Error(`Chapter ${chapter} must contain at least one numbered verse (>= 1)`);
  }

  // Validate real Rokid Ink pagination without character loss
  const annotated = buildAnnotatedPages(text, verses, {
    columns: 21,
    lines: 10,
    formatPrefix: (v) => (v.verse > 0 ? `[${v.verse}]` : ''),
  });
  if (!annotated.pages.length) {
    throw new Error(`Chapter ${chapter} produced zero pages`);
  }

  return {
    volumeIndex,
    chapterObject: {
      schema_version: 1,
      book_id: bookMeta.book_id,
      book_title: bookMeta.title,
      chapter,
      title,
      text,
      source: {
        sha256: sourceHash,
        format: bookMeta.source_format,
      },
      verses,
    },
  };
}

/**
 * Prepare a book directory (`<bookDir>/source/book.json` + `source/chapters.jsonl`)
 * into validated 100-chapter R2 JSONL shards, upload-manifest.json, book-manifest.json,
 * D1 import.sql (verified against migrations/novel-v1.sql), and report.json.
 */
export async function prepareBook(bookDir, { nowMs = Date.now(), schemaPath = resolve('migrations/novel-v1.sql') } = {}) {
  const root = resolve(bookDir);
  const sourceDir = join(root, 'source');
  const bookRaw = await readFile(join(sourceDir, 'book.json'), 'utf8');
  const chaptersRaw = await readFile(join(sourceDir, 'chapters.jsonl'), 'utf8');

  const meta = JSON.parse(bookRaw);
  if (!meta || typeof meta !== 'object' || !BOOK_ID_PATTERN.test(meta.book_id)) {
    throw new Error('book.json requires a valid book_id matching ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$');
  }
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (!title) throw new Error('book.json requires a non-empty title');
  const sourceFormat = meta.source_format || 'txt';
  if (!['txt', 'epub', 'md', 'other'].includes(sourceFormat)) {
    throw new Error(`Unsupported source_format: ${sourceFormat}`);
  }
  const author = typeof meta.author === 'string' ? meta.author.trim() : '';
  const summary = typeof meta.summary === 'string' ? meta.summary.trim() : '';
  const category = typeof meta.category === 'string' ? meta.category.trim() : '';
  const sortOrder = Number.isSafeInteger(meta.sort_order) ? meta.sort_order : 0;

  const bookMeta = { book_id: meta.book_id, title, author, summary, category, source_format: sourceFormat, sort_order: sortOrder };
  const sourceHash = sha256(Buffer.concat([Buffer.from(bookRaw, 'utf8'), Buffer.from('\n---\n', 'utf8'), Buffer.from(chaptersRaw, 'utf8')]));
  const hash16 = sourceHash.slice(0, 16);
  const objectPrefix = `novels/v1/${bookMeta.book_id}/${hash16}`;

  const rawLines = chaptersRaw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (!rawLines.length) throw new Error('source/chapters.jsonl is empty');

  const normalized = [];
  const warnings = [];
  for (let i = 0; i < rawLines.length; i++) {
    const parsed = JSON.parse(rawLines[i]);
    const entry = normalizeChapterInput(parsed, bookMeta, sourceHash);
    if (entry.chapterObject.chapter !== i + 1) {
      throw new Error(`Chapters must be strictly contiguous starting at 1; expected ${i + 1}, got ${entry.chapterObject.chapter}`);
    }
    const charLen = entry.chapterObject.text.length;
    if (charLen < SHORT_CHAPTER_WARN) {
      warnings.push({ chapter: i + 1, type: 'SHORT_CHAPTER', chars: charLen, message: `第 ${i + 1} 章字数偏少（${charLen}字）` });
    } else if (charLen > LONG_CHAPTER_WARN) {
      warnings.push({ chapter: i + 1, type: 'LONG_CHAPTER', chars: charLen, message: `第 ${i + 1} 章字数偏长（${charLen}字），建议确认是否漏分章` });
    }
    normalized.push(entry);
  }

  // Validate optional volumes
  const volumes = Array.isArray(meta.volumes) ? meta.volumes : [];
  for (let i = 0; i < volumes.length; i++) {
    const vol = volumes[i];
    if (!vol || !Number.isSafeInteger(vol.volume_index) || vol.volume_index < 1
      || typeof vol.title !== 'string' || !vol.title.trim()
      || !Number.isSafeInteger(vol.start_chapter) || !Number.isSafeInteger(vol.end_chapter)
      || vol.start_chapter < 1 || vol.end_chapter < vol.start_chapter || vol.end_chapter > normalized.length) {
      throw new Error(`Invalid volume entry at index ${i}`);
    }
  }

  // Clean previous r2 output to prevent stale shards
  const r2Root = join(root, 'r2');
  await rm(r2Root, { recursive: true, force: true });
  const shardDir = join(r2Root, ...objectPrefix.split('/'));
  await mkdir(shardDir, { recursive: true });

  const uploadObjects = [];
  const chapterRows = [];
  let totalVerses = 0;
  let totalChars = 0;

  for (let startIdx = 0; startIdx < normalized.length; startIdx += SHARD_SIZE) {
    const slice = normalized.slice(startIdx, startIdx + SHARD_SIZE);
    const startCh = slice[0].chapterObject.chapter;
    const endCh = slice[slice.length - 1].chapterObject.chapter;
    const fileName = `c${pad4(startCh)}-${pad4(endCh)}.jsonl`;
    const objectKey = `${objectPrefix}/${fileName}`;
    const localRelPath = `r2/${objectKey}`;
    const localAbsPath = join(root, ...localRelPath.split('/'));

    const buffers = [];
    let byteOffset = 0;
    for (const item of slice) {
      const chObj = item.chapterObject;
      const lineBytes = Buffer.from(JSON.stringify(chObj), 'utf8');
      const lineSha = sha256(lineBytes);
      chapterRows.push({
        chapter_number: chObj.chapter,
        title: chObj.title,
        volume_index: item.volumeIndex,
        verse_count: chObj.verses.length,
        char_count: chObj.text.length,
        object_key: objectKey,
        object_offset: byteOffset,
        object_bytes: lineBytes.length,
        object_sha256: lineSha,
      });
      totalVerses += chObj.verses.length;
      totalChars += chObj.text.length;
      buffers.push(lineBytes, Buffer.from('\n', 'utf8'));
      byteOffset += lineBytes.length + 1;
    }

    const shardBytes = Buffer.concat(buffers);
    await writeFile(localAbsPath, shardBytes);

    // Reverse-verify Range slicing against written bytes
    for (const row of chapterRows.slice(startIdx, startIdx + slice.length)) {
      const sliced = shardBytes.subarray(row.object_offset, row.object_offset + row.object_bytes);
      if (sha256(sliced) !== row.object_sha256) {
        throw new Error(`Shard verification failed at chapter ${row.chapter_number}`);
      }
    }

    uploadObjects.push({
      key: objectKey,
      local_path: localRelPath,
      bytes: shardBytes.length,
      sha256: sha256(shardBytes),
      content_type: 'application/x-ndjson',
      start_chapter: startCh,
      end_chapter: endCh,
      chapter_count: slice.length,
    });
  }

  const uploadManifest = {
    schema_version: 1,
    book_id: bookMeta.book_id,
    object_count: uploadObjects.length,
    objects: uploadObjects,
  };
  await writeFile(join(root, 'upload-manifest.json'), JSON.stringify(uploadManifest, null, 2) + '\n');

  const bookManifest = {
    schema_version: 1,
    book: {
      ...bookMeta,
      source_hash: sourceHash,
      object_prefix: objectPrefix,
      chapter_count: normalized.length,
      verse_count: totalVerses,
      total_chars: totalChars,
      created_at: nowMs,
      updated_at: nowMs,
    },
    volumes,
    shards: uploadObjects,
    chapters: chapterRows,
    warnings,
  };
  await writeFile(join(root, 'book-manifest.json'), JSON.stringify(bookManifest, null, 2) + '\n');

  // Build idempotent D1 import.sql
  const sqlLines = [
    '-- Auto-generated by scripts/prepare-book.mjs. Upload R2 shards BEFORE executing this SQL.',
    `DELETE FROM novels WHERE book_id = ${sqlString(bookMeta.book_id)};`,
    `INSERT INTO novels (book_id, title, author, summary, category, source_format, source_hash, chapter_count, verse_count, total_chars, object_prefix, published, sort_order, created_at, updated_at) VALUES (${sqlString(bookMeta.book_id)}, ${sqlString(bookMeta.title)}, ${sqlString(bookMeta.author)}, ${sqlString(bookMeta.summary)}, ${sqlString(bookMeta.category)}, ${sqlString(bookMeta.source_format)}, ${sqlString(sourceHash)}, ${normalized.length}, ${totalVerses}, ${totalChars}, ${sqlString(objectPrefix)}, 1, ${bookMeta.sort_order}, ${nowMs}, ${nowMs});`,
  ];
  for (const vol of volumes) {
    sqlLines.push(
      `INSERT INTO novel_volumes (book_id, volume_index, title, start_chapter, end_chapter) VALUES (${sqlString(bookMeta.book_id)}, ${vol.volume_index}, ${sqlString(vol.title.trim())}, ${vol.start_chapter}, ${vol.end_chapter});`,
    );
  }
  for (const row of chapterRows) {
    sqlLines.push(
      `INSERT INTO novel_chapters (book_id, chapter_number, title, volume_index, verse_count, char_count, object_key, object_offset, object_bytes, object_sha256) VALUES (${sqlString(bookMeta.book_id)}, ${row.chapter_number}, ${sqlString(row.title)}, ${row.volume_index === null ? 'NULL' : row.volume_index}, ${row.verse_count}, ${row.char_count}, ${sqlString(row.object_key)}, ${row.object_offset}, ${row.object_bytes}, ${sqlString(row.object_sha256)});`,
    );
  }
  const importSql = sqlLines.join('\n') + '\n';
  await writeFile(join(root, 'import.sql'), importSql);

  // Verify SQL against fresh in-memory SQLite initialized with migrations/novel-v1.sql
  const schemaSql = await readFile(schemaPath, 'utf8');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(schemaSql);
    db.exec(importSql);
    const fk = db.prepare('PRAGMA foreign_key_check;').all();
    if (fk.length) throw new Error(`SQLite foreign_key_check failed: ${JSON.stringify(fk)}`);
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM novel_chapters WHERE book_id = ?').get(bookMeta.book_id);
    if (countRow.c !== normalized.length) {
      throw new Error(`SQLite chapter count mismatch: expected ${normalized.length}, got ${countRow.c}`);
    }
  } finally {
    db.close();
  }

  const report = {
    status: 'passed',
    book_id: bookMeta.book_id,
    title: bookMeta.title,
    author: bookMeta.author,
    source_hash: sourceHash,
    object_prefix: objectPrefix,
    chapter_count: normalized.length,
    verse_count: totalVerses,
    total_chars: totalChars,
    shard_count: uploadObjects.length,
    warnings,
    checks: {
      chapterContiguity: 'passed',
      utf16VerseBoundaries: 'passed',
      rokidInkPagination: 'passed',
      r2RangeSha256: 'passed',
      sqliteSchemaAndForeignKeys: 'passed',
    },
  };
  await writeFile(join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: npm run book:prepare -- data/books/<book_id>');
    process.exitCode = 1;
  } else {
    prepareBook(target)
      .then((report) => console.log(JSON.stringify(report, null, 2)))
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  }
}
