-- Pharma-Helper Phase 4 Migration: Academic Analytics Dashboard
-- Adds user timezone preference, reliable mistake-retry event log, and analytics aggregation indexes.

ALTER TABLE users ADD COLUMN preferred_timezone TEXT;

CREATE TABLE IF NOT EXISTS mistake_retry_logs (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_labels_json TEXT NOT NULL DEFAULT '[]',
  is_correct INTEGER NOT NULL,
  earned_score REAL NOT NULL,
  retried_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_mistake_retry_logs_user_date
  ON mistake_retry_logs(user_id, retried_at);
CREATE INDEX IF NOT EXISTS idx_mistake_retry_logs_user_question
  ON mistake_retry_logs(user_id, question_id);

CREATE INDEX IF NOT EXISTS idx_attempt_items_attempt_answered
  ON attempt_items(attempt_id, answered_at);
CREATE INDEX IF NOT EXISTS idx_attempt_items_question
  ON attempt_items(question_id);
CREATE INDEX IF NOT EXISTS idx_attempts_mode_status
  ON attempts(mode, status, submitted_at);
CREATE INDEX IF NOT EXISTS idx_rev_items_question_completed
  ON revision_session_items(question_id, completed_at);
CREATE INDEX IF NOT EXISTS idx_audit_log_action_created
  ON audit_log(action, created_at);
