-- Global Google Drive Year Folder Shortcuts (Years 1-6)
-- Stores exactly six central administrator-configured Google Drive folder URLs.
-- Never pre-populates fabricated Drive URLs; all six start disabled and unconfigured.

CREATE TABLE IF NOT EXISTS drive_year_links (
  study_year INTEGER PRIMARY KEY NOT NULL CHECK (study_year BETWEEN 1 AND 6),
  folder_url TEXT,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  note_fr TEXT NOT NULL DEFAULT '',
  note_ar TEXT NOT NULL DEFAULT '',
  last_tested_at TEXT,
  last_test_status TEXT NOT NULL DEFAULT 'untested'
    CHECK (last_test_status IN ('untested', 'reachable', 'restricted', 'not_found', 'invalid', 'unreachable')),
  last_test_http_status INTEGER,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO drive_year_links (study_year, folder_url, is_enabled) VALUES
  (1, NULL, 0),
  (2, NULL, 0),
  (3, NULL, 0),
  (4, NULL, 0),
  (5, NULL, 0),
  (6, NULL, 0);
