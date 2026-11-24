# Pharma-Helper Architecture (Phase 0)

## Runtime Compatibility Note

Google AI Studio's Node/React runtime provisions **Vite + React 19 + Express (`server.ts`)** on port 3000 rather than **Next.js App Router + `next-intl`**.

To preserve 100% of the domain architecture without sacrificing any core engineering principle:

- **Database**: SQLite via `better-sqlite3` in `WAL` mode with `FTS5` full-text search and `Drizzle ORM` (`src/server/db/`). A `Turso / libSQL` adapter path is prepared in `src/server/db/turso-adapter.ts` for future serverless deployment.
- **Authentication & RBAC**: Custom server-side authentication using **Argon2id** (`argon2`), SHA-256 hashed tokens in SQLite `sessions`, HTTP-only cookies, CSRF origin validation, sliding-window rate limiting, and explicit `student` / `moderator` / `admin` permission sets (`src/server/services/auth-service.ts`).
- **Internationalization**: Typed French (`fr.json`) and Arabic (`ar.json`) message catalogs using `next-intl`-compatible nested JSON keys, dynamically switching `dir="ltr"` / `dir="rtl"` and `lang="fr"` / `lang="ar"`.
- **Storage & AI Boundaries**: `StorageProvider` (`src/server/storage/storage-provider.ts`) isolates filesystem storage; `AIProvider` (`src/server/services/ai-provider.ts`) is disabled by default with zero Gemini API calls in Phase 0.
- **Offline Pipeline**: Python 3.11 CLI scaffold under `pipeline/` defining `collect -> deduplicate -> classify -> extract -> ocr -> parse -> stage`.
