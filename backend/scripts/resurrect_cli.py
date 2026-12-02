"""
backend/scripts/resurrect_cli.py

Resurrect a .dbf through the running API and print its certificate summary
and injection-scan findings (spec 04 R6). Standard library only; used by the
file-drop command hook (.kiro/hooks/resurrect-on-drop.json).

    py backend/scripts/resurrect_cli.py sample-data/injection_fixture.dbf
    echo '{"file": "sample-data/x.dbf"}' | py backend/scripts/resurrect_cli.py

With no argument, the .dbf path is read from stdin: the hook's JSON (every
string value ending in .dbf is used) or a plain path. The API base comes from
LAZARUS_API_URL (default http://localhost:8000).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Iterable, TextIO

REPO_ROOT = Path(__file__).resolve().parents[2]
TIMEOUT_S = 300


def api_base() -> str:
    return os.environ.get("LAZARUS_API_URL", "http://localhost:8000").rstrip("/")


def _strings(value: Any) -> Iterable[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            yield from _strings(v)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v)


def paths_from_stdin(text: str) -> list[str]:
    """.dbf paths in the hook's JSON payload, or the stdin text itself as a path."""
    text = text.strip()
    if not text:
        return []
    try:
        payload = json.loads(text)
    except ValueError:
        return [text] if text.lower().endswith(".dbf") else []
    found: list[str] = []
    for s in _strings(payload):
        s = s.strip()
        if s.lower().endswith(".dbf") and s not in found:
            found.append(s)
    return found


def resolve(path: str) -> Path | None:
    p = Path(path)
    for candidate in ([p] if p.is_absolute() else [Path.cwd() / p, REPO_ROOT / p]):
        if candidate.is_file():
            return candidate
    return None


def _post(url: str, body: bytes = b"", content_type: str | None = None) -> dict[str, Any]:
    req = urllib.request.Request(url, data=body, method="POST")
    if content_type:
        req.add_header("Content-Type", content_type)
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
        return json.loads(resp.read().decode("utf-8"))


def upload(path: Path) -> dict[str, Any]:
    boundary = uuid.uuid4().hex
    name = path.name.replace('"', "_")
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n'
        "Content-Type: application/octet-stream\r\n\r\n"
    ).encode() + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    return _post(f"{api_base()}/api/resurrect", body, f"multipart/form-data; boundary={boundary}")


def scan(resurrection_id: str) -> dict[str, Any]:
    return _post(f"{api_base()}/api/resurrections/{resurrection_id}/injection-scan")


def _yn(ok: Any) -> str:
    return "yes" if ok else "NO"


def report(path: Path, cert: dict[str, Any], findings: dict[str, Any], out: TextIO) -> None:
    v = cert["verification"]
    pt = cert.get("property_tests") or {}
    lines = [
        f"Lazarus DB: resurrected {path.name}",
        f"  table:           resurrected.{cert['table_name']}",
        f"  resurrection id: {cert['resurrection_id']}",
        f"  rows loaded:     {cert['row_count']}",
        f"  encoding:        {cert['encoding']} ({cert['encoding_source']})",
        f"  record count ok: {_yn(v['record_count_ok'])}, checksum ok: {_yn(v['checksum_ok'])}, "
        f"round trip ok: {_yn(v['round_trip_ok'])}",
        f"  round_trip_verified: {str(v['round_trip_verified']).lower()}",
        f"  table checksum:  {v['table_checksum']}",
        f"  certificate:     {cert['certificate_id']}",
        f"  property tests:  {pt.get('example_count')} examples",
    ]
    items = findings["legacy"]["untrusted_legacy_data"]["content"]["findings"]
    lines.append(
        f"Injection scan: {findings['finding_count']} finding(s) in {findings['rows_scanned']} rows"
        + (" (flagged only, not followed)" if items else "")
    )
    for f in items:
        deleted = ", deleted row" if f.get("deleted") else ""
        lines.append(f"  row {f['_lazarus_row']}{deleted}, column {f['column']}: {f['snippet']!r}")
        lines.append(f"    reasons: {'; '.join(f['reasons'])}")
    out.write("\n".join(lines) + "\n")


def run_one(raw: str, out: TextIO, err: TextIO) -> bool:
    path = resolve(raw)
    if path is None:
        err.write(f"resurrect_cli: file not found: {raw}\n")
        return False
    try:
        cert = upload(path)
        findings = scan(str(cert["resurrection_id"]))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        try:
            detail = json.loads(detail).get("detail", detail)
        except ValueError:
            pass
        err.write(f"resurrect_cli: {path.name}: API error {exc.code}: {detail}\n")
        return False
    except (urllib.error.URLError, OSError) as exc:
        err.write(f"resurrect_cli: cannot reach {api_base()}: {exc}\n")
        return False
    report(path, cert, findings, out)
    return True


def main(argv: list[str] | None = None, stdin: TextIO | None = None,
         out: TextIO | None = None, err: TextIO | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    stdin = sys.stdin if stdin is None else stdin
    out = sys.stdout if out is None else out
    err = sys.stderr if err is None else err

    paths = list(argv)
    if not paths and not (hasattr(stdin, "isatty") and stdin.isatty()):
        paths = paths_from_stdin(stdin.read())
    if not paths:
        err.write("resurrect_cli: no .dbf path given (argument or stdin)\n")
        return 1
    ok = True
    for raw in paths:
        ok = run_one(raw, out, err) and ok
    return 0 if ok else 1


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")  # legacy text on a narrow console code page
    sys.exit(main())
