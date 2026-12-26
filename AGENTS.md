\## Credit-Saving Rules

\- Never scan the entire repo or run broad Glob/Grep across all folders.

\- Only read the exact files named in the prompt (max 3–4 files per turn).

\- Do not refactor, reformat, or explain unrelated code.

\- Keep responses brief: list only changed files and verification results.

\- Make minimal, additive edits only; do not rewrite full files unnecessarily.

\- Run `npx tsc --noEmit` only at the end of the task, not after every small edit.ss

## Security & Cybersecurity (Strict)
- Never hardcode API keys, secrets, tokens, or DB URLs; read from `process.env` only.
- Validate & sanitize all inputs (especially file uploads: check MIME type + size limit, never trust client filenames or raw paths).
- Prevent SQL injection and IDOR: use parameterized Drizzle queries only, and always scope reads/updates/deletes by the authenticated `userId`.
- Never return raw stack traces, internal errors, or secrets in API responses.
- Sanitize any rendered Markdown/HTML/SVG (especially AI outputs and `markmap`) to prevent XSS.
- Enforce auth checks on every protected route; never expose admin endpoints to students.
- Return `503` gracefully if an optional external API key (e.g., Gemini) is missing.

## UI/UX & Design System
- Follow the existing burgundy & charcoal theme and reuse existing surface classes (`ph-card`, `ph-hero-surface`, `ph-hero-dots`).
- Support all 3 languages (FR/AR/EN) and proper RTL/LTR layout (no broken alignment in Arabic).
- Keep layouts responsive (mobile + desktop), accessible (clear contrast, focus states, button labels), and uncluttered.
- Always include clean loading, empty, and error states for async actions.
- Do not introduce new UI libraries if existing components/CSS can do the job.

## Database & Code Quality
- Database changes must be additive and safe (no dropping tables, no destructive migrations, never touch existing Drive/staging data).
- Keep TypeScript strict: no unnecessary `any`, proper error typing.
- Keep edits minimal and localized; reuse existing helpers, auth middleware, and DB clients.
- Before finishing, verify with `npx tsc --noEmit` and `npm run build` (only once at the end).