---
name: security-and-vercel
description: Enforce Pharma-Helper API security, secret hygiene, git safety, and Vercel build rules.
---

# Security & Vercel Rules
- Require `ph_session` auth on protected routes and `admin:console` on admin routes.
- Validate all inputs with `zod` and use parameterized SQL queries only.
- Never expose `GMAIL_APP_PASSWORD`, tokens, or server secrets to the client or API responses.
- Never auto-commit or `git push` without explicit user instruction.
- Never read or hand-edit `api/index.js`; rebuild it only via `npm run build:api`.
