ALTER TABLE questions ADD COLUMN has_official_corrige INTEGER NOT NULL DEFAULT 1;
ALTER TABLE questions ADD COLUMN ai_solution TEXT;
ALTER TABLE questions ADD COLUMN ai_solution_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_questions_status_corrige ON questions(status, has_official_corrige);

INSERT OR IGNORE INTO users (
  id,
  username,
  email,
  password_hash,
  full_name,
  role,
  study_year,
  preferred_locale,
  preferred_theme,
  is_active,
  created_at,
  updated_at
) VALUES (
  'pool_sans_corrige',
  'pool_sans_corrige',
  NULL,
  '!locked-system-pool!',
  'Pool Sans Corrigé Officiel',
  'moderator',
  2,
  'fr',
  'light',
  0,
  '2026-01-01T00:00:00.000Z',
  '2026-01-01T00:00:00.000Z'
);
