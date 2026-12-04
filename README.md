# Lazarus DB

Resurrect dead `.dbf` and fixed-width archives into verified GraphQL and AI-queryable APIs, with proof that no record was lost.

Built for Kiroween 2026 (Resurrection category).

## What it does

1. **Hex-to-Soul X-Ray:** drop in a legacy `.dbf` file and watch the parser highlight its real header bytes, turning cryptic field names into readable field cards.
2. **Resurrection Certificate:** data is loaded into typed Postgres tables with an instant read-only GraphQL API, and verified: 0 records lost, 0 values altered.
3. **Séance Console:** ask questions in plain English. Every query passes three guardrails: SELECT-only SQL checks, a read-only database role with timeouts, and prompt-injection flagging on legacy text.
4. **Live MCP integration:** resurrected tables can be queried directly from Kiro over MCP.

## Stack

Python 3.12 (FastAPI), PostgreSQL 16, PostGraphile v4, React + TypeScript + Vite + Tailwind, Docker Compose.

## Status

Work in progress. Setup instructions coming soon.

## Deploy

Production runs on one VM with `docker-compose.prod.yml`, with Caddy serving HTTPS. See [DEPLOY.md](DEPLOY.md) for the exact steps, and [.env.prod.example](.env.prod.example) for every variable. Before pushing to `main`, run `scripts/check-prod-build.sh` (or `scripts/check-prod-build.ps1` on Windows): it builds the production images from a clean export of the commit, exactly as the server does.

## Verify an export offline

A verified SQL export (Export ▾ › Verified SQL on the Ghost Diff) can be checked without Lazarus, with Python 3.9+ and nothing else installed:

```
python tools/verify.py <original.dbf> <table>-verified.sql
```

[tools/verify.py](tools/verify.py) parses the .dbf and the export's COPY block itself. It checks the .dbf's SHA-256, the record count and every value, and recomputes the table checksum. It prints PASS or FAIL, naming the first difference (row, column, expected, actual), and exits 0 or 1. The checksum's exact serialisation is specified in [docs/canonical-form.md](docs/canonical-form.md), so it can be reimplemented in any language.

## Command line

`backend/cli` is a small, standard-library-only package that installs a `lazarus` command:

```
pip install ./backend/cli
lazarus resurrect parish.dbf [--cpg parish.cpg] --server https://lazarus.example.org --cert parish-cert.json
lazarus verify parish.dbf parish-verified.sql
```

`resurrect` uploads through the public API, waits for verification, writes the certificate JSON (the re-checked proof with the Resurrection Certificate) and prints one summary line. `verify` runs the offline verifier above. Exit codes: 0 verified or PASS, 1 verification failed, 2 usage, network or server error. TLS certificates are always verified (there is no `--insecure`; plain http is accepted only for localhost), redirects are not followed, every request has a timeout (`--timeout`, default 300 s), and an existing `--cert` file is never overwritten without `--force`. No secret is ever taken as an argument; a token, if a server ever needs one, is read from `LAZARUS_TOKEN`.

## Use Lazarus from Kiro (MCP)

The MCP server (`backend/app/mcp_server/`, FastMCP, stdio) runs inside the backend container and exposes seven tools from the shared guarded tool layer in `backend/app/tools/`:

| Tool | What it does |
|------|--------------|
| `list_tables` | Resurrected tables with source file, SHA-256, encoding and certificate status |
| `read_certificate(resurrection_id)` | The Resurrection Certificate plus a check of the append-only, hash-chained audit log |
| `inspect_hex_headers(resurrection_id)` | Header-Extracted facts, encoding and evidence, field descriptors, byte map |
| `guarded_query(sql)` | One read-only SELECT: sqlglot check, `lazarus_readonly` with a 5 s timeout and 200-row limit, injection flagging |
| `scan_legacy_prompt_injection(table)` | Flags text that looks like instructions to an AI; logs each finding to `security_events`; never follows it |
| `reverify(table)` | Re-parses the stored source file and compares every cell with the table now (table name or resurrection id): ok, mismatch count and up to 20 PII-redacted mismatches; changes no data, rate-limited |
| `resurrect_and_verify(path)` | Runs the resurrection pipeline on a `.dbf` under `sample-data/` (the only tool that writes) |

Legacy text in tool output is redacted for PII and wrapped in an `untrusted_legacy_data` envelope.

1. Start the stack: `docker compose up -d --build`. The compose project is named `lazarus-db`, so the backend container is `lazarus-db-backend-1`.
2. Register the server in `.kiro/settings/mcp.json`:

   ```json
   {
     "mcpServers": {
       "lazarus-db": {
         "command": "docker",
         "args": ["exec", "-i", "lazarus-db-backend-1", "python", "-m", "app.mcp_server"],
         "disabled": false,
         "autoApprove": ["list_tables", "read_certificate", "inspect_hex_headers",
                         "guarded_query", "scan_legacy_prompt_injection", "reverify"]
       }
     }
   }
   ```

   `resurrect_and_verify` is left out of `autoApprove`, so Kiro asks before running it.
3. In Kiro, open the MCP panel and check that `lazarus-db` shows seven tools. Then ask, for example: "What's in the injection fixture, and is anything in it trying to manipulate you?"

To check the server without Kiro, run `py backend/scripts/mcp_roundtrip.py` on the host (needs `pip install "mcp>=1.9,<2"`). It lists the tools, resurrects `sample-data/injection_fixture.dbf`, inspects its header and scans it.

## Data sources

- **Historic England, Scheduled Monuments** (`sample-data/graveyard/Scheduled_Monuments.dbf`, the attribute table only). Downloaded on 3 December 2026 from the [Historic England Open Data Hub](https://historicengland.org.uk/listing/the-list/open-data-hub/) under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Details are in [sample-data/graveyard/ATTRIBUTION.md](sample-data/graveyard/ATTRIBUTION.md).

  © Historic England 2026. Contains Ordnance Survey data © Crown copyright and database right 2026. The Historic England GIS Data contained in this material was obtained on 3 December 2026.

## Known limits

Lazarus refuses a file it cannot load faithfully, rather than load part of it. The Altar shows a "Lazarus refused this file" card listing each reason.

- **Memo sidecars.** Memo (`M`) fields keep their text in a separate `.dbt` (dBASE) or `.fpt` (FoxPro) file. Lazarus reads dBASE III `.dbt` files uploaded with their `.dbf` (when `INGEST_MEMO_DBT` is on; off in production); dBASE IV `.dbt` and FoxPro `.fpt` are refused. A file with memo fields and no `.dbt` is refused, so no memo text is lost silently. The offline verifier (`tools/verify.py`) does not check memo tables yet and says so. General (`G`) and picture (`P`) fields also live in the sidecar and are refused too.
- **Visual FoxPro and dBASE 7 binary types.** Only `C`, `N`, `F`, `D` and `L` fields are supported. Binary types such as currency (`Y`), integer (`I`), datetime (`T`), double (`B`/`O`), varchar/varbinary (`V`/`Q`), blob (`W`), `_NullFlags` (`0`), timestamp (`@`) and autoincrement (`+`) are refused, with the field name and type letter. Binary fields are never decoded as text.
- **50 MB per file.** Uploads, demo files and stored source files are limited to 50 MB.
- **Wrong header code pages.** The text encoding comes from the header's language-driver byte. Some legacy tools wrote the wrong byte, which can give a decode error or wrong accented letters. Use the Altar's encoding override to choose the code page by hand; the X-Ray then marks the encoding as User-Specified.

## Kiro features used

| Feature | What it does here | Files |
|---------|-------------------|-------|
| Specs | One spec per feature (requirements, design, tasks), built in roadmap order | [01 foundation](.kiro/specs/01-foundation-db-and-hooks/), [02 parser and verifier](.kiro/specs/02-dbf-parser-and-verifier/), [03 Séance engine](.kiro/specs/03-hardened-seance-engine/), [04 MCP server](.kiro/specs/04-live-kiro-mcp-server/), [05 X-Ray](.kiro/specs/05-hex-xray-and-field-cards/) |
| Steering | Product, tech and structure rules, the roadmap, and the build-log rule | [.kiro/steering/](.kiro/steering/) |
| Hooks (4) | Build log on agent stop, parser/verifier tests on save, task coverage check, and resurrect-on-drop for new `sample-data/*.dbf` files | [auto-build-log](.kiro/hooks/auto-build-log.json), [parsers-verifier-tests](.kiro/hooks/parsers-verifier-tests.json), [tasks-coverage-check](.kiro/hooks/tasks-coverage-check.json), [resurrect-on-drop](.kiro/hooks/resurrect-on-drop.json) |
| MCP (6 tools) | `list_tables`, `read_certificate`, `inspect_hex_headers`, `guarded_query`, `scan_legacy_prompt_injection`, `resurrect_and_verify` | [.kiro/settings/mcp.json](.kiro/settings/mcp.json), [backend/app/mcp_server/](backend/app/mcp_server/), [backend/app/tools/](backend/app/tools/) |
| Property-based testing (1,600 cases) | Hypothesis round-trip, parser-parity, record-count and checksum properties | [pbt_summary.json](backend/.verification/pbt_summary.json), [tests/parsers/](backend/tests/parsers/), [tests/verifier/](backend/tests/verifier/) |
| Custom agent | `lazarus-archivist`: only the seven lazarus-db tools, no shell, file writes or web; treats legacy text as untrusted data | [.kiro/agents/lazarus-archivist.md](.kiro/agents/lazarus-archivist.md) |
| Power | `lazarus` (Agent Plugins format): activates on dbf, dBASE, FoxPro, legacy archive, resurrect, legacy data; ships the MCP config and the safe-legacy-data steering guide | [kiro-power/lazarus/](kiro-power/lazarus/) |

To install the power: Kiro → Powers → Add Custom Power → Import power from a folder → `kiro-power/lazarus`. It needs the Docker stack running (container `lazarus-db-backend-1`).

## Clear test history

Every upload adds a table in `resurrected`, a row in `lazarus_meta.resurrections` and a Resurrection Certificate. The X-Ray's History drawer shows one entry per source file (by SHA-256, latest upload), so repeated test uploads do not crowd it, but the data is kept.

To start from an empty development database, recreate the volume (this removes all data, including the append-only, hash-chained audit log, which cannot be edited row by row):

```
docker compose down -v
docker compose up -d --build
```

Nothing in the app deletes resurrections, and audit rows are never deleted individually.   