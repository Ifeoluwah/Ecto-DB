---
inclusion: always
---

# Lazarus DB: design language

**A precise instrument with a haunted soul.** Data surfaces are calm, exact and dense. Moments are theatrical. Never mix the two up.

## Data surfaces (calm, exact)
Tables, benchmark rows, header facts, schema inspector, certificate details, reports, audit footer.
- Layered dark surfaces: page #09090B, card #111114, recessed well #0C0C0E; 1px border-white/[0.08]; inset top highlight `shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]`.
- Hairline dividers (white/5), compact rows (~32px), no thick rounded outlines.
- Labels: sans, text-xs, zinc-400. Values and numbers: mono, `tabular-nums`, zinc-100.
- Section titles: 11px uppercase, tracking-wider, zinc-400 (zinc-500 fails 4.5:1 contrast on cards).
- Badges: soft tint (e.g. bg-emerald-500/10 text-emerald-300 border border-emerald-500/20), 11px uppercase.
- Compact by default; details one click away (expand, toggle, drawer). Never dump long lists or raw dumps by default.
- Hover = faint tint only. Selected = tinted fill + 2px left accent bar.

## Moments (theatrical, keep them)
The Altar drop and ritual count-up, the certificate stamp landing ("thump"), the three rings lighting in sequence or cracking red, the certificate cracking on tamper, raw bytes in the hex and diff panes (CRT texture, glow), the Sigil landing.
- Keep CRT texture and glow ONLY on raw bytes / legacy-side content and these moments. Never on ordinary data surfaces.
- All motion respects `prefers-reduced-motion` (instant swap, no animation).

## One palette
- Emerald = verified, alive, Lazarus value.
- Rose/red = altered, failed, blocked.
- Amber = flagged, warning, needs attention.
- Zinc = everything else. No new accent colours.

## Honesty in the UI
- Every number, sample, version and error shown is generated from real data or a real run. Never hardcode example values.
- Wording: "Resurrection Certificate", "hash-based verification", "verified". Never "cryptographic", "attestation", "signed", or compliance claims.
- Labels say where a fact came from (header-extracted, detected, inferred, summary of results, from schema).
- A chart or summary only ever shows what the returned rows contain.

## Consistency
- Reuse shared components (status dots, provenance badges, segmented switch, compact card, expand panel) rather than one-off styles.
- Same row height, accent style and "compact by default" pattern on every page.
