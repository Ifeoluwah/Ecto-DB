"""
backend/scripts/make_header_peek_fixtures.py

Writes the header-peek parity fixture (spec 11 Task A) from the server's own
parser: the real header bytes of three sample files and the facts parse_dbf
reports for them. Two identical copies are written, one per layer, so the
frontend never imports from backend/:

    backend/tests/parsers/header_peek_fixtures.json      (backend parity test)
    frontend/src/test-fixtures/header_peek_fixtures.json (browser peek tests)

Run in the backend container with the repo mounted, e.g.

    docker compose run --rm --no-deps -v ./:/repo backend \
        python /repo/backend/scripts/make_header_peek_fixtures.py --repo /repo

backend/tests/parsers/test_header_peek_fixtures.py checks both copies.
"""
from __future__ import annotations

import argparse
import base64
import json
import sys
from pathlib import Path

FILES = ["tl_2019_us_county.dbf", "ne_10m_admin_0_countries.dbf", "graveyard/Scheduled_Monuments.dbf"]
BACKEND_COPY = Path("backend/tests/parsers/header_peek_fixtures.json")
FRONTEND_COPY = Path("frontend/src/test-fixtures/header_peek_fixtures.json")


def build(sample_dir: Path) -> str:
    from app.graveyard.router import header_date
    from app.parsers.dbf import LANGUAGE_DRIVER_MAP, parse_dbf

    out = []
    for rel in FILES:
        data = (sample_dir / rel).read_bytes()
        p = parse_dbf(data)
        b = p.header["language_driver_byte"]
        out.append({
            "file": rel,
            "size": len(data),
            "header_b64": base64.b64encode(data[: p.header["header_length"]]).decode(),
            "expected": {
                "rows": p.header["record_count"],
                "columns": len(p.fields),
                "version": p.header["version"],
                "last_updated": header_date(p),
                "language_driver_byte": b,
                "declared": LANGUAGE_DRIVER_MAP.get(b),
            },
        })
    return json.dumps(out, indent=1) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[1])
    ap.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[2], help="repository root")
    ap.add_argument("--samples", type=Path, default=None, help="sample-data directory (default <repo>/sample-data)")
    args = ap.parse_args()
    sys.path.insert(0, str(args.repo / "backend"))
    text = build(args.samples or args.repo / "sample-data")
    for rel in (BACKEND_COPY, FRONTEND_COPY):
        target = args.repo / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8", newline="\n")
        print(f"wrote {rel}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
