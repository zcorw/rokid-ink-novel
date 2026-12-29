-- Async translation job status table for hybrid fast-path + 202 polling (adapts to Rokid 5s socket timeout).
CREATE TABLE IF NOT EXISTS translation_jobs (
  job_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  model TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  sentence_count INTEGER NOT NULL,
  translation TEXT,
  thinking_mode TEXT,
  error_code TEXT,
  error_message TEXT,
  error_status INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_translation_jobs_created_at ON translation_jobs(created_at);
