# Database Schema & Migrations

- Engine: SQLite 3 (`better-sqlite3`) configured with `journal_mode = WAL`, `foreign_keys = ON`, and `busy_timeout = 5000`.
- ORM: Drizzle ORM (`src/server/db/schema.ts`).
- Initial Migration: `src/server/db/migrations/0000_initial.sql`, tracked in `_migrations`.
- Full-Text Search: `modules_fts`, `chapters_fts`, `questions_fts`, and `document_pages_fts` (FTS5 `unicode61 remove_diacritics 2`) kept synchronized via `INSERT`/`UPDATE`/`DELETE` SQLite triggers.
- Entities covered: Identity (`universities`, `users`, `sessions`), Curriculum (`modules`, `chapters`, `tags`), Documents (`sources`, `documents`, `document_pages`), Question Bank (`questions`, `question_options`, `question_media`, `question_stats`), Exams (`exam_sets`, `exam_set_items`, `exam_templates`, `attempts`, `attempt_items`), Learning (`decks`, `flashcards`, `card_states`, `review_logs`, `mistake_entries`, `topic_mastery`, `daily_activity`, `goals`, `bookmarks`), Administration (`crawl_sources`, `ingestion_jobs`, `ingestion_items`, `reports`, `audit_log`, `settings`).
