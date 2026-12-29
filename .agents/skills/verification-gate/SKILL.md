---
name: verification-gate
description: Mandatory build, typecheck, syntax, and test checks before reporting completion.
---

# Verification Gate
- Before claiming done, run:
  - `npx tsc --noEmit`
  - `npm run build`
  - `node --check api/index.js`
  - relevant `npx tsx --test` suites
- Never run `npm audit fix --force`.
