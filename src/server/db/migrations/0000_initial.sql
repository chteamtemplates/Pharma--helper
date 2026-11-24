-- Pharma-Helper Phase 0 Initial Migration (SQLite + WAL + FTS5)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS universities (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  name_fr TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  city TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_universities_code ON universities(code);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE,
  email TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'moderator', 'admin')),
  study_year INTEGER NOT NULL DEFAULT 1 CHECK (study_year BETWEEN 1 AND 6),
  university_id TEXT REFERENCES universities(id) ON DELETE SET NULL,
  preferred_locale TEXT NOT NULL DEFAULT 'fr' CHECK (preferred_locale IN ('fr', 'ar')),
  preferred_theme TEXT NOT NULL DEFAULT 'light' CHECK (preferred_theme IN ('light', 'dark', 'system')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_study_year ON users(study_year);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  user_agent TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS modules (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE,
  study_year INTEGER NOT NULL CHECK (study_year BETWEEN 1 AND 6),
  semester INTEGER NOT NULL DEFAULT 1 CHECK (semester IN (1, 2)),
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  description_fr TEXT NOT NULL DEFAULT '',
  description_ar TEXT NOT NULL DEFAULT '',
  coefficient REAL NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_demo_seed INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_modules_year_sort ON modules(study_year, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS uq_modules_code ON modules(code);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  summary_fr TEXT NOT NULL DEFAULT '',
  summary_ar TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_demo_seed INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chapters_module_slug ON chapters(module_id, slug);
CREATE INDEX IF NOT EXISTS idx_chapters_module_sort ON chapters(module_id, sort_order);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name_fr TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tags_slug ON tags(slug);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('local_inbox', 'admin_upload', 'approved_web')),
  base_url TEXT,
  license_status TEXT NOT NULL DEFAULT 'unknown' CHECK (license_status IN ('unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted')),
  university_id TEXT REFERENCES universities(id) ON DELETE SET NULL,
  is_approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sources_approved ON sources(is_approved);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  module_id TEXT REFERENCES modules(id) ON DELETE SET NULL,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar', 'en', 'mixed')),
  sha256_hash TEXT NOT NULL UNIQUE,
  storage_key TEXT NOT NULL,
  source_url TEXT,
  page_count INTEGER NOT NULL DEFAULT 0,
  license_status TEXT NOT NULL DEFAULT 'unknown' CHECK (license_status IN ('unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'published', 'archived')),
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_documents_module ON documents(module_id);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);

CREATE TABLE IF NOT EXISTS document_pages (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  extracted_text TEXT NOT NULL DEFAULT '',
  ocr_confidence REAL,
  image_storage_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_document_pages_doc_num ON document_pages(document_id, page_number);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  question_type TEXT NOT NULL CHECK (question_type IN ('QCS', 'QCM')),
  scoring_mode TEXT NOT NULL DEFAULT 'strict' CHECK (scoring_mode IN ('strict', 'partial')),
  language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar')),
  stem TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  difficulty INTEGER NOT NULL DEFAULT 3 CHECK (difficulty BETWEEN 1 AND 5),
  source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  source_page INTEGER,
  source_question_ref TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'published', 'flagged', 'retired')),
  version INTEGER NOT NULL DEFAULT 1,
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_questions_module_status ON questions(module_id, status);
CREATE INDEX IF NOT EXISTS idx_questions_chapter_status ON questions(chapter_id, status);

CREATE TABLE IF NOT EXISTS question_options (
  id TEXT PRIMARY KEY NOT NULL,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (label IN ('A', 'B', 'C', 'D', 'E')),
  option_text TEXT NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_question_options_q_label ON question_options(question_id, label);

CREATE TABLE IF NOT EXISTS question_media (
  id TEXT PRIMARY KEY NOT NULL,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  alt_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_question_media_question ON question_media(question_id);

CREATE TABLE IF NOT EXISTS question_stats (
  question_id TEXT PRIMARY KEY NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  attempts_count INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  avg_response_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS exam_sets (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  university_id TEXT REFERENCES universities(id) ON DELETE SET NULL,
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  academic_year TEXT,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  scoring_mode TEXT NOT NULL DEFAULT 'strict' CHECK (scoring_mode IN ('strict', 'partial')),
  is_published INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_exam_sets_module ON exam_sets(module_id);

CREATE TABLE IF NOT EXISTS exam_set_items (
  id TEXT PRIMARY KEY NOT NULL,
  exam_set_id TEXT NOT NULL REFERENCES exam_sets(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  question_version INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_exam_set_items_order ON exam_set_items(exam_set_id, question_id);

CREATE TABLE IF NOT EXISTS exam_templates (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  question_count INTEGER NOT NULL DEFAULT 20,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_exam_templates_module ON exam_templates(module_id);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('practice', 'exam_set', 'exam_template', 'revision')),
  exam_set_id TEXT REFERENCES exam_sets(id) ON DELETE SET NULL,
  exam_template_id TEXT REFERENCES exam_templates(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'expired')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deadline_at TEXT,
  submitted_at TEXT,
  score_percent REAL
);
CREATE INDEX IF NOT EXISTS idx_attempts_user_status ON attempts(user_id, status);

CREATE TABLE IF NOT EXISTS attempt_items (
  id TEXT PRIMARY KEY NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  question_version INTEGER NOT NULL DEFAULT 1,
  selected_labels_json TEXT NOT NULL DEFAULT '[]',
  is_flagged INTEGER NOT NULL DEFAULT 0,
  is_correct INTEGER,
  earned_score REAL,
  answered_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_attempt_items_attempt_question ON attempt_items(attempt_id, question_id);

CREATE TABLE IF NOT EXISTS decks (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT REFERENCES modules(id) ON DELETE SET NULL,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_decks_module ON decks(module_id);

CREATE TABLE IF NOT EXISTS flashcards (
  id TEXT PRIMARY KEY NOT NULL,
  deck_id TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
  front_text TEXT NOT NULL,
  back_text TEXT NOT NULL,
  source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_flashcards_deck ON flashcards(deck_id);

CREATE TABLE IF NOT EXISTS card_states (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  flashcard_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  state INTEGER NOT NULL DEFAULT 0,
  last_review_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_card_states_user_card ON card_states(user_id, flashcard_id);
CREATE INDEX IF NOT EXISTS idx_card_states_due ON card_states(user_id, due_at);

CREATE TABLE IF NOT EXISTS review_logs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  flashcard_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL,
  reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  elapsed_days REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_review_logs_user_date ON review_logs(user_id, reviewed_at);

CREATE TABLE IF NOT EXISTS mistake_entries (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'learning', 'mastered')),
  consecutive_correct INTEGER NOT NULL DEFAULT 0,
  next_review_at TEXT,
  last_missed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mistake_entries_user_q ON mistake_entries(user_id, question_id);
CREATE INDEX IF NOT EXISTS idx_mistake_entries_user_status ON mistake_entries(user_id, status);

CREATE TABLE IF NOT EXISTS topic_mastery (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  alpha REAL NOT NULL DEFAULT 1,
  beta REAL NOT NULL DEFAULT 1,
  sample_count INTEGER NOT NULL DEFAULT 0,
  mastery_estimate REAL NOT NULL DEFAULT 0.5,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_topic_mastery_user_chapter ON topic_mastery(user_id, chapter_id);

CREATE TABLE IF NOT EXISTS daily_activity (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_date TEXT NOT NULL,
  questions_answered INTEGER NOT NULL DEFAULT 0,
  flashcards_reviewed INTEGER NOT NULL DEFAULT 0,
  minutes_studied INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_activity_user_date ON daily_activity(user_id, activity_date);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  module_id TEXT REFERENCES modules(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  target_date TEXT,
  daily_question_target INTEGER NOT NULL DEFAULT 20,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('question', 'document', 'chapter')),
  entity_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookmarks_user_entity ON bookmarks(user_id, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS crawl_sources (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  allowed_domain TEXT NOT NULL,
  crawl_delay_seconds INTEGER NOT NULL DEFAULT 5 CHECK (crawl_delay_seconds >= 5),
  respect_robots_txt INTEGER NOT NULL DEFAULT 1,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  last_crawled_at TEXT
);

CREATE TABLE IF NOT EXISTS ingestion_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  stage TEXT NOT NULL CHECK (stage IN ('collect', 'deduplicate', 'classify', 'extract', 'ocr', 'parse', 'stage')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_status ON ingestion_jobs(status);

CREATE TABLE IF NOT EXISTS ingestion_items (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES ingestion_jobs(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  raw_payload_json TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ingestion_items_job_status ON ingestion_items(job_id, review_status);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY NOT NULL,
  reporter_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('question', 'document', 'chapter')),
  entity_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
  handled_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_user_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- FULL-TEXT SEARCH (SQLite FTS5)
-- ============================================================================

CREATE VIRTUAL TABLE IF NOT EXISTS modules_fts USING fts5(
  module_id UNINDEXED,
  code,
  title_fr,
  title_ar,
  description_fr,
  description_ar,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_modules_fts_insert AFTER INSERT ON modules BEGIN
  INSERT INTO modules_fts(module_id, code, title_fr, title_ar, description_fr, description_ar)
  VALUES (new.id, new.code, new.title_fr, new.title_ar, new.description_fr, new.description_ar);
END;

CREATE TRIGGER IF NOT EXISTS trg_modules_fts_update AFTER UPDATE ON modules BEGIN
  DELETE FROM modules_fts WHERE module_id = old.id;
  INSERT INTO modules_fts(module_id, code, title_fr, title_ar, description_fr, description_ar)
  VALUES (new.id, new.code, new.title_fr, new.title_ar, new.description_fr, new.description_ar);
END;

CREATE TRIGGER IF NOT EXISTS trg_modules_fts_delete AFTER DELETE ON modules BEGIN
  DELETE FROM modules_fts WHERE module_id = old.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS chapters_fts USING fts5(
  chapter_id UNINDEXED,
  module_id UNINDEXED,
  title_fr,
  title_ar,
  summary_fr,
  summary_ar,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_chapters_fts_insert AFTER INSERT ON chapters BEGIN
  INSERT INTO chapters_fts(chapter_id, module_id, title_fr, title_ar, summary_fr, summary_ar)
  VALUES (new.id, new.module_id, new.title_fr, new.title_ar, new.summary_fr, new.summary_ar);
END;

CREATE TRIGGER IF NOT EXISTS trg_chapters_fts_update AFTER UPDATE ON chapters BEGIN
  DELETE FROM chapters_fts WHERE chapter_id = old.id;
  INSERT INTO chapters_fts(chapter_id, module_id, title_fr, title_ar, summary_fr, summary_ar)
  VALUES (new.id, new.module_id, new.title_fr, new.title_ar, new.summary_fr, new.summary_ar);
END;

CREATE TRIGGER IF NOT EXISTS trg_chapters_fts_delete AFTER DELETE ON chapters BEGIN
  DELETE FROM chapters_fts WHERE chapter_id = old.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS questions_fts USING fts5(
  question_id UNINDEXED,
  module_id UNINDEXED,
  stem,
  explanation,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_questions_fts_insert AFTER INSERT ON questions BEGIN
  INSERT INTO questions_fts(question_id, module_id, stem, explanation)
  VALUES (new.id, new.module_id, new.stem, new.explanation);
END;

CREATE TRIGGER IF NOT EXISTS trg_questions_fts_update AFTER UPDATE ON questions BEGIN
  DELETE FROM questions_fts WHERE question_id = old.id;
  INSERT INTO questions_fts(question_id, module_id, stem, explanation)
  VALUES (new.id, new.module_id, new.stem, new.explanation);
END;

CREATE TRIGGER IF NOT EXISTS trg_questions_fts_delete AFTER DELETE ON questions BEGIN
  DELETE FROM questions_fts WHERE question_id = old.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS document_pages_fts USING fts5(
  page_id UNINDEXED,
  document_id UNINDEXED,
  extracted_text,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_document_pages_fts_insert AFTER INSERT ON document_pages BEGIN
  INSERT INTO document_pages_fts(page_id, document_id, extracted_text)
  VALUES (new.id, new.document_id, new.extracted_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_document_pages_fts_update AFTER UPDATE ON document_pages BEGIN
  DELETE FROM document_pages_fts WHERE page_id = old.id;
  INSERT INTO document_pages_fts(page_id, document_id, extracted_text)
  VALUES (new.id, new.document_id, new.extracted_text);
END;

CREATE TRIGGER IF NOT EXISTS trg_document_pages_fts_delete AFTER DELETE ON document_pages BEGIN
  DELETE FROM document_pages_fts WHERE page_id = old.id;
END;
