---
name: i18n-and-rtl
description: Strict FR/EN/AR localization, natural academic Arabic, and logical RTL/LTR styling.
---

# i18n & RTL Rules
- Zero hardcoded UI strings; maintain exact key parity across `fr.json`, `en.json`, and `ar.json`.
- Use natural academic Arabic phrasing (avoid literal word-for-word translations).
- Use logical CSS utilities only (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, `text-start`).
- Force `dir="ltr"` on `@Chahine00`, `PH-XXXX`, emails, URLs, `Ctrl+K`, and Latin Drive filenames.
