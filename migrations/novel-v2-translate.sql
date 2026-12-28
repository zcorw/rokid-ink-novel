-- Rokid Ink Novel D1 schema v2: translation cache for POST /novel/translate

CREATE TABLE IF NOT EXISTS translation_cache (
  cache_key TEXT NOT NULL PRIMARY KEY CHECK (length(cache_key) = 64),
  model TEXT NOT NULL CHECK (length(model) > 0),
  target_lang TEXT NOT NULL CHECK (length(target_lang) > 0),
  source_text TEXT NOT NULL CHECK (length(source_text) > 0),
  translation TEXT NOT NULL CHECK (length(translation) > 0),
  created_at INTEGER NOT NULL CHECK (created_at >= 0)
);

CREATE INDEX IF NOT EXISTS idx_translation_cache_created
  ON translation_cache(created_at DESC);
