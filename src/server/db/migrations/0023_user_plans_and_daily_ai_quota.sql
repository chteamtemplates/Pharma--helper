ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro'));
ALTER TABLE users ADD COLUMN daily_ai_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN daily_ai_date TEXT;
