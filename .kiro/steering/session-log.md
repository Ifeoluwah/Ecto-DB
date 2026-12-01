---
inclusion: always
---

# Session log rule

Maintain `docs/kiro-notes.md` as a running build log for the Kiroween write-up.

At the end of every response where you created or changed files, append an entry under the current spec's heading (create the heading if missing, e.g. `## Spec 01: foundation-db-and-hooks`):

- **Date/time**
- **User prompt:** the user's request, quoted verbatim if under 300 characters, otherwise a faithful one-line summary
- **What Kiro did:** 1–2 lines (files created or changed, tests run and their result)
- **Correction:** if the user corrected, rejected or redirected your work, say what was wrong and what changed. Write "none" otherwise.
- **Kiro feature used:** spec, steering, hook, MCP, property-based testing, or chat

Rules:
- Append only. Never edit or delete earlier entries.
- Keep each entry under 8 lines.
- Never log secrets, API keys, passwords or `.env` contents.
- Do not log purely conversational replies where no files changed.
