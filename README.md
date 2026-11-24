# Pharma-Helper

Educational platform for pharmacy students in Algeria covering a six-year curriculum (Years 1–6), structured study modules, bilingual French/Arabic (RTL) support, custom Argon2id authentication, and an SQLite (`better-sqlite3` WAL + FTS5) persistence layer.

> **Phase 0 — Foundation Notice**: This release implements the foundational architecture, authentication, role-based access control, bilingual UI shell, SQLite schema/migrations, and editable Years 1–6 synthetic demo curriculum. No official university content or fabricated medical QCM items are published in Phase 0.

## Architecture Implemented

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Radix UI primitives (`Dialog`, `Tabs`, `Slot`), `lucide-react`, bilingual `fr` / `ar` JSON dictionaries with automatic `dir="rtl"` / `dir="ltr"` switching, and light/dark themes.
- **Backend**: Express (`server.ts`) serving `/api/*` endpoints and Vite dev middleware (or static `dist/` in production) on port `3000`.
- **Database**: SQLite via `better-sqlite3` in `WAL` mode, Drizzle ORM (`src/server/db/schema.ts`), SQL migrations (`src/server/db/migrations/0000_initial.sql`), and `FTS5` virtual tables (`modules_fts`, `chapters_fts`, `questions_fts`, `document_pages_fts`) with sync triggers. Prepared serverless adapter path for Turso/libSQL in `src/server/db/turso-adapter.ts`.
- **Security**: Argon2id password hashing (`argon2`), SHA-256 hashed HTTP-only session tokens, CSRF origin verification, sliding-window rate limiting, Zod validation, and strict RBAC separating `student`, `moderator`, and `admin` permissions.
- **Offline Pipeline Scaffold**: Python 3.11 CLI package under `pipeline/` (`collect -> deduplicate -> classify -> extract -> ocr -> parse -> stage`).

## Setup & Execution

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Run database migrations and seed Years 1–6 curriculum**:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
3. **Start development server (port 3000)**:
   ```bash
   npm run dev
   ```
4. **Initial Administrator Account**:
   - Either configure `ADMIN_INITIAL_PASSWORD` in server environment variables before starting, **or** open the **Admin Setup / Setup Admin** tab on the login screen on first run to claim the initial administrator account (automatically locked once claimed).
5. **Run TypeScript checks, unit tests, and production build**:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
