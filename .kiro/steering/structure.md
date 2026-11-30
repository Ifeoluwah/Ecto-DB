---
inclusion: always
---

# Lazarus DB: repository structure

The repo is organised by layer. Each layer lives in its own top-level directory. Docker Compose ties them together.

```
lazarus-db/
├── backend/                  # Python 3.12 / FastAPI
│   ├── app/
│   │   ├── main.py           # FastAPI app entry point
│   │   ├── config.py         # pydantic-settings (incl. LLM_BASE_URL, LLM_MODEL)
│   │   ├── db/
│   │   │   └── pools.py      # Separate ingestor and readonly connection pools
│   │   ├── parsers/          # Own binary DBF parser (byte-offset aware)
│   │   ├── verifier/         # Value-level verification, SHA-256 checksums, round-trip export
│   │   ├── seance/           # Text-to-SQL, three-ring guardrails, injection flagging
│   │   └── mcp_server/       # FastMCP server (list tables, read certs, guarded query)
│   ├── db/
│   │   ├── init.sh           # Roles, schemas, audit tables; passwords from env
│   │   └── migrations/       # Later changes, numbered NNN-description.sql, forward-only
│   ├── tests/                # Pytest + Hypothesis; subfolders mirror app/ (tests/parsers, tests/verifier, ...)
│   │   ├── conftest.py       # Hypothesis profiles: fast (default) and full
│   │   └── test_foundation.py
│   └── requirements.txt
│
├── frontend/                 # React + TypeScript + Vite + Tailwind
│   ├── src/
│   │   ├── components/
│   │   │   ├── HexXray/      # Hex dump with highlighted header bytes, field cards
│   │   │   ├── Certificate/  # Resurrection Certificate view + before/after slider
│   │   │   └── Seance/       # Query console UI with animated rings
│   │   ├── App.tsx
│   │   └── main.tsx
│   └── package.json
│
├── sample-data/              # Demo .dbf files (US Census TIGER/Line counties; small injection fixture)
│
├── .kiro/
│   ├── steering/             # Steering docs (roadmap, product, tech, structure)
│   ├── specs/                # One folder per spec (requirements, design, tasks)
│   ├── hooks/                # Kiro event hooks
│   └── settings/             # MCP config
│
├── docker-compose.yml        # Development compose file
├── docker-compose.prod.yml   # Production compose file (single VM, public URL)
├── .env.example              # All required env vars documented; no secrets committed
└── README.md
```

## Conventions

- **No secrets in the repo.** All secrets and environment-specific values go in `.env` (gitignored). `.env.example` documents every variable.
- **Spec order = build order.** Features are built in the order defined in `roadmap.md`. Do not start a later spec while the current one has failing tests or an incomplete acceptance check.
- **Tests mirror the code they test.** Backend tests live under `backend/tests/`, in subfolders matching `app/` (e.g. `tests/parsers/` for `app/parsers/`).
- **Database setup.** Initial roles, schemas and audit tables are created by `backend/db/init.sh`. Later changes go in `backend/db/migrations/`, numbered `NNN-description.sql` and forward-only. Never edit a migration that has already run; add a new one.
- **Demo data is in `sample-data/`.** Do not describe demo data as from a specific year or decade unless the file header confirms it.
- **`dbfread` is a test oracle only.** It is a test dependency, never used in the production parse path.
