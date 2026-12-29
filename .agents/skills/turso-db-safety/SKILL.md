---
name: turso-db-safety
description: Safe Turso/SQLite schema migrations, cold-start schema guards, and data preservation.
---

# Turso DB Safety
- Write sequential, idempotent migrations and `ensure*Schema` guards for Vercel cold starts.
- Use safe SQLite `CHECK` table-swaps when altering constrained columns.
- Never drop student rows or `questions.resource_id` in migrations or cleanups.
- Test every migration against an in-memory `:memory:` SQLite database before applying.
