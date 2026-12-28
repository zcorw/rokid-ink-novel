-- Rokid Ink Novel D1 schema v1 (chapter-verse model + 100-chapter R2 shards)

CREATE TABLE IF NOT EXISTS novels (
  book_id TEXT NOT NULL PRIMARY KEY
    CHECK (length(book_id) BETWEEN 1 AND 64
      AND book_id GLOB '[a-zA-Z0-9]*'
      AND book_id NOT GLOB '*[^a-zA-Z0-9._-]*'),
  title TEXT NOT NULL CHECK (length(title) > 0),
  author TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  source_format TEXT NOT NULL CHECK (source_format IN ('txt', 'epub', 'md', 'other')),
  source_hash TEXT NOT NULL CHECK (length(source_hash) = 64),
  chapter_count INTEGER NOT NULL CHECK (chapter_count > 0),
  verse_count INTEGER NOT NULL CHECK (verse_count > 0),
  total_chars INTEGER NOT NULL CHECK (total_chars > 0),
  object_prefix TEXT NOT NULL UNIQUE,
  published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL CHECK (created_at >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
);

CREATE TABLE IF NOT EXISTS novel_volumes (
  book_id TEXT NOT NULL REFERENCES novels(book_id) ON DELETE CASCADE,
  volume_index INTEGER NOT NULL CHECK (volume_index >= 1),
  title TEXT NOT NULL CHECK (length(title) > 0),
  start_chapter INTEGER NOT NULL CHECK (start_chapter >= 1),
  end_chapter INTEGER NOT NULL CHECK (end_chapter >= start_chapter),
  PRIMARY KEY (book_id, volume_index)
);

CREATE TABLE IF NOT EXISTS novel_chapters (
  book_id TEXT NOT NULL REFERENCES novels(book_id) ON DELETE CASCADE,
  chapter_number INTEGER NOT NULL CHECK (chapter_number >= 1),
  title TEXT NOT NULL CHECK (length(title) > 0),
  volume_index INTEGER,
  verse_count INTEGER NOT NULL CHECK (verse_count > 0),
  char_count INTEGER NOT NULL CHECK (char_count > 0),
  object_key TEXT NOT NULL CHECK (length(object_key) > 0),
  object_offset INTEGER NOT NULL CHECK (object_offset >= 0),
  object_bytes INTEGER NOT NULL CHECK (object_bytes > 0),
  object_sha256 TEXT NOT NULL CHECK (length(object_sha256) = 64),
  PRIMARY KEY (book_id, chapter_number)
);

CREATE INDEX IF NOT EXISTS idx_novels_published_order
  ON novels(published, sort_order, updated_at DESC, book_id);

CREATE INDEX IF NOT EXISTS idx_novel_chapters_book_volume
  ON novel_chapters(book_id, volume_index, chapter_number);
