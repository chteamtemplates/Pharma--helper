-- Step 1 Pre-Phase 6 Hygiene: University-specific curriculum & semester modeling + authoritative platform phase

ALTER TABLE modules ADD COLUMN university_id TEXT REFERENCES universities(id) ON DELETE SET NULL;
ALTER TABLE exam_templates ADD COLUMN university_id TEXT REFERENCES universities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_modules_year_sem_univ ON modules(study_year, semester, university_id);
CREATE INDEX IF NOT EXISTS idx_exam_templates_univ ON exam_templates(university_id);

-- Guarantee synthetic demo seed modules remain faculty-agnostic (never assigned to real universities)
UPDATE modules SET university_id = NULL WHERE is_demo_seed = 1;

-- Synchronize authoritative platform phase metadata
INSERT INTO settings (key, value_json, updated_at)
VALUES (
  'platform.phase',
  '{"currentPhase":5,"label":"Phase 5 — Admin Control Center"}',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
)
ON CONFLICT(key) DO UPDATE SET
  value_json = excluded.value_json,
  updated_at = excluded.updated_at;
