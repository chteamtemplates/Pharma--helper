-- Pharma-Helper Phase 3 Migration: Learning & Retention Engine
-- Flashcards, ts-fsrs Card States & Review Logs, Mistakes Notebook, Smart Revision Sessions

ALTER TABLE decks ADD COLUMN description_fr TEXT NOT NULL DEFAULT '';
ALTER TABLE decks ADD COLUMN description_ar TEXT NOT NULL DEFAULT '';
ALTER TABLE decks ADD COLUMN is_official INTEGER NOT NULL DEFAULT 0;
ALTER TABLE decks ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_decks_owner_official ON decks(owner_user_id, is_official);

ALTER TABLE flashcards ADD COLUMN hints TEXT NOT NULL DEFAULT '';
ALTER TABLE flashcards ADD COLUMN module_id TEXT REFERENCES modules(id) ON DELETE SET NULL;
ALTER TABLE flashcards ADD COLUMN chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE flashcards ADD COLUMN source_question_id TEXT REFERENCES questions(id) ON DELETE SET NULL;
ALTER TABLE flashcards ADD COLUMN language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar'));
ALTER TABLE flashcards ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_flashcards_module ON flashcards(module_id);
CREATE INDEX IF NOT EXISTS idx_flashcards_source_question ON flashcards(source_question_id);

ALTER TABLE card_states ADD COLUMN elapsed_days REAL NOT NULL DEFAULT 0;
ALTER TABLE card_states ADD COLUMN scheduled_days REAL NOT NULL DEFAULT 0;
ALTER TABLE card_states ADD COLUMN learning_steps INTEGER NOT NULL DEFAULT 0;

ALTER TABLE review_logs ADD COLUMN idempotency_key TEXT;
ALTER TABLE review_logs ADD COLUMN state_before INTEGER NOT NULL DEFAULT 0;
ALTER TABLE review_logs ADD COLUMN state_after INTEGER NOT NULL DEFAULT 0;
ALTER TABLE review_logs ADD COLUMN stability_after REAL NOT NULL DEFAULT 0;
ALTER TABLE review_logs ADD COLUMN difficulty_after REAL NOT NULL DEFAULT 0;
ALTER TABLE review_logs ADD COLUMN due_after TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_logs_user_idempotency
  ON review_logs(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_review_logs_user_card
  ON review_logs(user_id, flashcard_id, reviewed_at);

ALTER TABLE mistake_entries ADD COLUMN wrong_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE mistake_entries ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE mistake_entries ADD COLUMN last_reviewed_at TEXT;
ALTER TABLE mistake_entries ADD COLUMN mastered_at TEXT;
CREATE INDEX IF NOT EXISTS idx_mistake_entries_user_next_review
  ON mistake_entries(user_id, status, next_review_at);

CREATE TABLE IF NOT EXISTS revision_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes IN (10, 20, 40)),
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  target_item_count INTEGER NOT NULL,
  completed_item_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_revision_sessions_user_status
  ON revision_sessions(user_id, status, started_at);

CREATE TABLE IF NOT EXISTS revision_session_items (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES revision_sessions(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('flashcard', 'mistake_question', 'weak_chapter_question', 'exam_priority_question')),
  flashcard_id TEXT REFERENCES flashcards(id) ON DELETE CASCADE,
  question_id TEXT REFERENCES questions(id) ON DELETE CASCADE,
  completed_at TEXT,
  rating INTEGER,
  selected_labels_json TEXT NOT NULL DEFAULT '[]',
  is_correct INTEGER,
  earned_score REAL
);
CREATE INDEX IF NOT EXISTS idx_revision_session_items_session
  ON revision_session_items(session_id, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rev_items_session_flashcard
  ON revision_session_items(session_id, flashcard_id)
  WHERE flashcard_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_rev_items_session_question
  ON revision_session_items(session_id, question_id)
  WHERE question_id IS NOT NULL;
