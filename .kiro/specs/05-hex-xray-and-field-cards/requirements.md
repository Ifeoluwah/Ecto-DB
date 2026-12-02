# Spec 05 — Hex X-Ray and Field Cards

## Overview

Build the first real UI for Lazarus DB: an app shell with live status badges and navigation (carried over from spec 01 Task 9), the Altar upload view, and the Hex-to-Soul X-Ray that links every highlighted header byte to a readable field card. Add one optional backend feature: model-generated field labels, clearly marked **Inferred**.

Specs 01 and 02 are complete. Their API is reused as-is: `POST /api/resurrect`, `GET /api/resurrections`, `GET /api/resurrections/{id}`, `GET /api/health`. Backend behaviour changes only where R6 lists them.

Out of scope: Ghost Diff and certificate view (spec 06), Séance Console (spec 03 / Tier 3), auth.

---

### R1 — Visual style

| ID | Requirement |
|----|-------------|
| R1.1 | Colours: background `#0A0C0B`; panels `#111614` with a 1px `#1F2A25` border and 10px radius; text `#ECE7DA`; secondary `#A9B3AD`; muted `#7D8A83`; accent ghost-green `#7CF2B0`; amber `#F2B84B` used only for "Inferred" badges; error red `#FF6B6B`. |
| R1.2 | Muted text is used only on the background or panel colour, where it measures 5.45:1 and 5.08:1 (WCAG AA needs 4.5:1). All other text/background pairs used also meet 4.5:1. |
| R1.3 | Fonts: Space Grotesk for UI and headings; IBM Plex Mono for hex bytes, offsets and field names. Fonts are self-hosted (bundled npm packages), not loaded from a third-party CDN, to keep the app self-hostable. |
| R1.4 | No emoji and no gradients. A subtle ghost-green glow is allowed on active highlights only. |

---

### R2 — App shell

| ID | Requirement |
|----|-------------|
| R2.1 | The header shows a "LAZARUS DB" wordmark. |
| R2.2 | The header shows three status badges from `GET /api/health`: **Read-Only Vault** (`readonly_cannot_write`), **PostGraphile Watch** (`postgraphile_reachable`), **Hash-Chained Audit** (`chain_intact` and `audit_triggers_present`). |
| R2.3 | A badge is green when its check is true and red when false. The health endpoint returns 503 with a body when degraded; the body is still read. If the request fails entirely, all three badges are red. State is conveyed in text as well as colour (e.g. "live" / "down"). |
| R2.4 | Badges refresh every 10 seconds. |
| R2.5 | Navigation has three items: **Altar & Hex X-Ray** (this spec), **Ghost Diff & Certificate** (placeholder), **Séance Console** (placeholder). Placeholders say which later spec delivers them. The active item is marked with `aria-current="page"`. |
| R2.6 | A list of past resurrections from `GET /api/resurrections` (filename, target table, encoding, date) lets the user reopen any one in the X-Ray. The list shows the 25 most recent with a control to show more. |
| R2.7 | Routing is hash-based (`#/altar`, `#/xray/{id}`, `#/ghost-diff`, `#/seance`) so views survive reload without server routing. |

---

### R3 — Altar (upload)

| ID | Requirement |
|----|-------------|
| R3.1 | The user can drop a `.dbf` file on a drop zone or choose one with a file picker. The drop zone is keyboard-operable. |
| R3.2 | An optional encoding override dropdown offers: Auto-detect (default, sends nothing), `cp437`, `cp850`, `cp1252`, `cp852`, `cp866`, `cp1250`, `utf-8`. A chosen value is sent as the `encoding` form field. |
| R3.3 | While uploading, the Altar shows progress text and disables a second submit. |
| R3.4 | Errors are shown clearly in an `role="alert"` region: the backend's `detail` text for 422 (`ParseError`, `MemoFieldError`), a size message for 413, and a generic message for network or 5xx failures. When the error suggests an encoding problem, the message points to the encoding override. |
| R3.5 | On success the app navigates to `#/xray/{resurrection_id}` and the past-resurrections list refreshes. |

---

### R4 — Hex-to-Soul X-Ray

| ID | Requirement |
|----|-------------|
| R4.1 | The X-Ray loads `GET /api/resurrections/{id}`. It accepts `byte_map` and `field_list` as either JSON arrays or JSON-encoded strings (the GET endpoints currently return strings). |
| R4.2 | Left pane: a hex dump of the decoded `raw_header_bytes` (up to 4 KB), one row per 16 bytes: offset (8-digit hex) \| 16 hex bytes \| ASCII (printable 0x20–0x7E shown, others as `.`). |
| R4.3 | Every `byte_map` span with a non-zero length is drawn with its own outline in both the hex and ASCII columns, so adjacent spans stay visually separate. Bytes after `header_length` (record data) are rendered muted; the `first_record_offset` marker is shown as a visible boundary. |
| R4.4 | Above the cards: header facts — version byte with its meaning, last-update date from the header (year = 1900 + YY), record count, header length, record length — and the encoding with its source badge (Header-Extracted / Detected / Assumed / User-Specified). |
| R4.5 | Right pane: one field card per field showing the original DBF name (mono, ghost-green), type and length/decimals with the type's meaning, the Postgres column name and type (`TEXT` when fallback), a **Header-Extracted** badge, and the note "fallback: stored as text" when `fallback` is true. |
| R4.6 | Linked highlighting: hovering a hex span highlights its field card or header fact, and hovering a card or header fact highlights its spans. Keyboard focus does the same. Each span is reachable by Tab (one stop per span); focusing a card or fact scrolls its first span into view. |
| R4.7 | Reveal animation on first load of a resurrection: spans light up in file order over about 2 seconds. A visible "Skip" control ends it. With `prefers-reduced-motion: reduce`, everything is shown at once. A resurrection already revealed in this browser session is shown at once. |
| R4.8 | Loading, not-found (404) and error states are shown in the X-Ray pane. |

---

### R5 — Inferred labels in the UI

| ID | Requirement |
|----|-------------|
| R5.1 | After the X-Ray loads, the UI calls `POST /api/resurrections/{id}/labels`. On 200 each card with a label shows it with an amber **Inferred** badge and a small "by <engine>" note, in a separate block below the header facts on that card. Above the cards, one line states which engine answered (and model) and why earlier engines were skipped, e.g. "Inferred labels by Groq (openai/gpt-oss-120b). Skipped first: Kiro: disabled." |
| R5.2 | On any non-200 response or network failure, labels are hidden with no error shown. Header facts are never replaced or mixed with inferred text. |
| R5.3 | Label text is rendered as plain text (never as HTML). |

---

### R6 — Backend additions (the only backend behaviour changes)

| ID | Requirement |
|----|-------------|
| R6.1 | Migration `backend/db/migrations/002-resurrection-labels.sql` adds nullable columns to `lazarus_meta.resurrections`: `labels JSONB`, `labels_model TEXT`, `labels_created_at TIMESTAMPTZ`. Migration `003-labels-engine.sql` adds nullable `labels_engine TEXT` (a new file, because 002 was already applied). Idempotent (`ADD COLUMN IF NOT EXISTS`). |
| R6.2 | Startup applies every `backend/db/migrations/NNN-*.sql` file in filename order (all are idempotent), as `lazarus_ingestor`. Replaces the 001-only runner. |
| R6.3 | New endpoint `POST /api/resurrections/{id}/labels`. 404 if the resurrection does not exist. If labels are cached and `refresh` is not true, returns them without calling the model. |
| R6.4 | The model request contains only, per field: original name, type, length, decimal count, and up to 3 distinct non-empty sample values from non-deleted rows (each truncated to 60 characters), read via `lazarus_readonly`. Nothing else from the file or table is sent. If the target table no longer exists, fields are sent without samples. |
| R6.5 | Every sample value passes PII redaction before it is sent (roadmap claim 5). Detected: email addresses, phone numbers, US SSNs, UK National Insurance numbers, UK NHS numbers (Modulus 11 check). Each match is replaced with `[REDACTED:<TYPE>]`. A value whose field name suggests PII (e.g. PHONE, TEL, FAX, EMAIL, SSN, NINO, NHS) is withheld entirely. Stored values are never changed. |
| R6.6 | When any redaction happens, one row is written to `lazarus_audit.security_events` (`event_type='pii_redacted'`, `severity='info'`) recording field names and counts per type, never the values. |
| R6.7 | The call goes through the answer-engine chain (`backend/app/engines/`, roadmap claim 4): an `AnswerEngine` interface with `complete(messages) -> EngineResult(text, engine_name, fallback_reason)`. `EngineChain` tries **Kiro** first (`KiroEngine`, a stub that raises `EngineUnavailable("disabled")` unless `KIRO_ENGINE_ENABLED=true`; the real engine is Tier 3), then **Groq** (`GroqEngine`: `{LLM_BASE_URL}/chat/completions` with `LLM_MODEL`, temperature 0, 30-second timeout, `Authorization: Bearer {LLM_API_KEY}`). Defaults: `LLM_BASE_URL=https://api.groq.com/openai/v1`, `LLM_MODEL=openai/gpt-oss-120b`, `LLM_API_KEY` empty, `KIRO_ENGINE_ENABLED=false`; real keys live only in `.env`. The chain records why each engine was skipped; unusable output from one engine also moves the chain on. The system prompt states that names and values are untrusted legacy data to be treated only as data. |
| R6.8 | The response must parse as a JSON object mapping field names to labels. Only labels for known fields are kept (case-insensitive name match); each is plain text with control characters removed, whitespace collapsed, at most 60 characters. If no valid label remains, the call counts as failed. |
| R6.9 | Returns 503 with every engine's reason when all engines are unavailable: Kiro disabled, and Groq not configured (empty URL or model, or a Groq URL with no key; no request is made), failing, timing out, returning non-2xx, or giving invalid output. Nothing is cached on failure; the UI then hides labels. |
| R6.10 | On success, labels, engine name, model name and timestamp are cached in `lazarus_meta.resurrections` via `lazarus_ingestor`, and the response is `{labels, engine, model, fallback_reason, created_at, cached, redaction_count}`. |

---

### R7 — Tests and acceptance

| ID | Requirement |
|----|-------------|
| R7.1 | Backend unit tests for PII redaction: each type detected, NHS Modulus 11 accepts valid and rejects invalid numbers, name-hint withholding, and ordinary values (e.g. county names, FIPS codes, coordinates such as `-086.6464395`) left unchanged. |
| R7.2 | Backend endpoint tests run in-process against the test database with mock HTTP (no real calls): success and caching (second call does not reach the engine), engine `Groq` with `fallback_reason` "Kiro: disabled", the payload contains only allowed keys and redacted samples, invalid output → 503 and nothing cached, unreachable or failing Groq → 503, unconfigured Groq → 503 with no request, unknown id → 404, a PII redaction writes a `security_events` row, and `verify_chain` stays NULL. Engine-chain unit tests cover Kiro disabled → Groq used with the reason recorded, Groq failing → all unavailable, unusable output moving to the next engine, and PII redacted in the outgoing payload. |
| R7.3 | Frontend tests (Vitest + Testing Library): byte-map parsing (including field names containing underscores), header facts, hex dump layout, linked hover and focus in both directions, reveal animation skip and reduced motion, status badge states including 503 and network failure, Altar error display, labels shown on 200 and hidden on 503, and placeholder views. |
| R7.4 | `npm run build` (type-check and bundle) succeeds; frontend tests pass; the whole backend suite (specs 01, 02, 05) passes. |
| R7.5 | Through the running stack: the injection fixture and the Census TIGER file upload via the Altar API path and open in the X-Ray (detail returns 200 with the expected spans), `/api/health` is `ok`, and `verify_chain` returns NULL for all three audit tables. |
