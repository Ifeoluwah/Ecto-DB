"""
lazarus: the Lazarus DB command line (spec 11 Task C).

    lazarus resurrect <file.dbf> [--cpg F] --server URL --cert out.json [--force] [--timeout S]
    lazarus verify <file.dbf> <export.sql>

Exit codes: 0 verified / PASS, 1 verification failed, 2 usage, network or server error.

Standard library only. Safety:
- TLS certificates are always verified (ssl.create_default_context); there is no
  --insecure flag. Plain http is accepted only for a loopback server (local dev).
- No secrets on the command line: if a token is ever needed it is read from the
  LAZARUS_TOKEN environment variable and sent as a bearer token.
- Redirects are never followed, every request has a timeout, and responses are
  read up to a size cap.
- --cert is never overwritten unless --force is given.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
import socket
import ssl
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, NoReturn

from . import _verify

EXIT_OK, EXIT_FAILED, EXIT_ERROR = 0, 1, 2

# Mirrors backend/app/ingest/limits.py (the CLI is installed on its own, so it cannot import it).
REQUEST_TIMEOUT_S = 300  # per request (connect and each read); a resurrection is verified before the API answers
DBF_MAX_BYTES = 50 * 1024 * 1024
CPG_MAX_BYTES = 64
MAX_RESPONSE_BYTES = 32 * 1024 * 1024


class CliError(Exception):
    """A usage, network or server error: exit code 2 with this message."""


class _ArgParser(argparse.ArgumentParser):
    def error(self, message: str) -> NoReturn:  # usage errors exit 2, as argparse does, with our prefix
        self.print_usage(sys.stderr)
        print(f"lazarus: {message}", file=sys.stderr)
        raise SystemExit(EXIT_ERROR)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        raise CliError(f"the server answered with a redirect ({code}) to {newurl!r}; lazarus does not follow redirects")


def _is_loopback(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def server_base(url: str) -> str:
    """Validate --server: https anywhere, http only for loopback; no credentials, query or fragment."""
    parts = urllib.parse.urlsplit(url.strip())
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise CliError(f"--server must be an https:// URL, got {url!r}")
    if parts.username or parts.password:
        raise CliError("--server must not contain credentials; use the LAZARUS_TOKEN environment variable if a token is needed")
    if parts.query or parts.fragment:
        raise CliError("--server must not have a query or fragment")
    if parts.scheme == "http" and not _is_loopback(parts.hostname):
        raise CliError("--server must use https:// (plain http is allowed only for localhost)")
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path.rstrip("/"), "", ""))


class Client:
    def __init__(self, base: str, timeout: float) -> None:
        self.base = base
        self.timeout = timeout
        context = ssl.create_default_context()  # verifies certificates and host names; never disabled
        self.opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=context), _NoRedirect())
        self.token = os.environ.get("LAZARUS_TOKEN") or None

    def request(self, method: str, path: str, body: bytes | None = None, content_type: str | None = None) -> Any:
        req = urllib.request.Request(self.base + path, data=body, method=method)
        req.add_header("Accept", "application/json")
        req.add_header("User-Agent", "lazarus-cli")
        if content_type:
            req.add_header("Content-Type", content_type)
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with self.opener.open(req, timeout=self.timeout) as resp:
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
        except urllib.error.HTTPError as exc:
            detail = _detail(exc.read(64 * 1024))
            raise CliError(f"the server refused the request (HTTP {exc.code}): {detail}") from None
        except CliError:
            raise
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, ssl.SSLError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise CliError(f"could not reach {self.base}: {reason}") from None
        if len(raw) > MAX_RESPONSE_BYTES:
            raise CliError("the server's response is larger than the CLI accepts")
        try:
            return json.loads(raw)
        except ValueError:
            raise CliError("the server's response is not JSON") from None


def _detail(raw: bytes) -> str:
    try:
        body = json.loads(raw)
        detail = body.get("detail") if isinstance(body, dict) else None
        if isinstance(detail, str):
            return detail[:500]
    except ValueError:
        pass
    return raw[:200].decode("utf-8", errors="replace") or "no detail"


def _multipart(fields: list[tuple[str, str, bytes]], data: dict[str, str]) -> tuple[bytes, str]:
    boundary = f"lazarus-{uuid.uuid4().hex}"
    out = bytearray()
    for name, value in data.items():
        out += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
    for name, filename, content in fields:
        safe = filename.replace("\\", "_").replace('"', "_").replace("\r", "_").replace("\n", "_")
        out += (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{safe}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        out += content + b"\r\n"
    out += f"--{boundary}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={boundary}"


def _read_input(path: str, limit: int, what: str) -> bytes:
    p = Path(path)
    if not p.is_file():
        raise CliError(f"{what} {path!r} is not a file")
    size = p.stat().st_size
    if size > limit:
        raise CliError(f"{what} {path!r} is {size:,} bytes; the limit is {limit:,}")
    with p.open("rb") as fh:
        data = fh.read(limit + 1)
    if len(data) > limit:
        raise CliError(f"{what} {path!r} is larger than {limit:,} bytes")
    return data


def _write_cert(path: Path, body: dict[str, Any], force: bool) -> None:
    text = json.dumps(body, indent=2, sort_keys=True) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not force:
        # Exclusive create: refuses an existing file, even one that appeared during the upload.
        try:
            with path.open("x", encoding="utf-8") as fh:
                fh.write(text)
        except FileExistsError:
            raise CliError(f"{path} exists; pass --force to overwrite it") from None
        return
    fd, tmp = tempfile.mkstemp(prefix=".lazarus-", suffix=".json", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)  # atomic: never a half-written certificate
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def _short(sha: str | None) -> str:
    return f"{sha[:8]}…{sha[-8:]}" if sha and len(sha) > 20 else str(sha)


def cmd_resurrect(args: argparse.Namespace) -> int:
    base = server_base(args.server)
    cert_path = Path(args.cert)
    if cert_path.exists() and not args.force:  # fail before uploading anything
        raise CliError(f"{cert_path} exists; pass --force to overwrite it")
    if not args.file.lower().endswith(".dbf"):
        raise CliError(f"{args.file!r} is not a .dbf file")
    data = _read_input(args.file, DBF_MAX_BYTES, "the .dbf")
    files = [("file", Path(args.file).name, data)]
    if args.cpg:
        files.append(("cpg", Path(args.cpg).name, _read_input(args.cpg, CPG_MAX_BYTES, "the .cpg")))
    body, ctype = _multipart(files, {})
    client = Client(base, args.timeout)
    result = client.request("POST", "/api/resurrect", body, ctype)
    if not isinstance(result, dict) or not isinstance(result.get("resurrection_id"), str):
        raise CliError("the server's response has no resurrection id")
    rid = urllib.parse.quote(result["resurrection_id"], safe="")
    proof = client.request("GET", f"/api/resurrections/{rid}/proof")
    if not isinstance(proof, dict):
        raise CliError("the server's proof is not a JSON object")
    verification = result.get("verification") or {}
    verified = verification.get("round_trip_verified") is True and proof.get("all_match") is True
    cert = {
        "lazarus_cli": 1,
        "server": base,
        "source_file": Path(args.file).name,
        "resurrection_id": result["resurrection_id"],
        "already_resurrected": bool(result.get("already_resurrected")),
        "verified": verified,
        "verification": verification,
        "proof": proof,
    }
    _write_cert(cert_path, cert, args.force)
    c = proof.get("certificate") or {}
    status = "VERIFIED" if verified else "FAILED"
    print(
        f"{status} {Path(args.file).name} -> resurrected.{proof.get('table', '?')} · "
        f"{proof.get('table_record_count', '?')} rows · checksum {_short(proof.get('table_checksum'))} · "
        f"certificate #{c.get('seq', '?')} · written to {cert_path}"
    )
    return EXIT_OK if verified else EXIT_FAILED


def cmd_verify(args: argparse.Namespace) -> int:
    """tools/verify.py (vendored as _verify.py, byte-identical), with the same exit codes as its main()."""
    try:
        return EXIT_OK if _verify.verify(args.file, args.export, out=sys.stdout) else EXIT_FAILED
    except OSError as exc:
        raise CliError(str(exc)) from None


def build_parser() -> argparse.ArgumentParser:
    p = _ArgParser(prog="lazarus", description="Lazarus DB command line. Exit 0 verified, 1 failed, 2 error.")
    sub = p.add_subparsers(dest="command", required=True, parser_class=_ArgParser)
    r = sub.add_parser("resurrect", help="upload a .dbf, wait for verification, write the certificate JSON")
    r.add_argument("file", help="the .dbf to resurrect")
    r.add_argument("--cpg", help="its .cpg code page sidecar (same name)")
    r.add_argument("--server", required=True, help="the Lazarus DB server, e.g. https://lazarus.example.org")
    r.add_argument("--cert", required=True, help="where to write the certificate JSON")
    r.add_argument("--force", action="store_true", help="overwrite --cert if it exists")
    r.add_argument("--timeout", type=float, default=REQUEST_TIMEOUT_S, help=f"seconds per request (default {REQUEST_TIMEOUT_S})")
    r.set_defaults(run=cmd_resurrect)
    v = sub.add_parser("verify", help="check a verified SQL export against the original .dbf, offline")
    v.add_argument("file", help="the original .dbf")
    v.add_argument("export", help="the export.sql downloaded from Lazarus DB")
    v.set_defaults(run=cmd_verify)
    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:  # --help exits 0; usage errors exit 2
        return int(exc.code or 0)
    if getattr(args, "timeout", 1) <= 0:
        print("lazarus: --timeout must be positive", file=sys.stderr)
        return EXIT_ERROR
    try:
        return args.run(args)
    except CliError as exc:
        print(f"lazarus: {exc}", file=sys.stderr)
        return EXIT_ERROR
    except KeyboardInterrupt:
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
