"""
Spec 11 Task C: the `lazarus` CLI. Exit codes 0 / 1 / 2 against a real Lazarus
server (the FastAPI app under uvicorn on a loopback port) and against small stub
servers for the failure modes: verification failed, server errors, redirects,
slow responses, TLS. Plus `lazarus verify` on a real and a tampered export.
"""
from __future__ import annotations

import asyncio
import datetime
import http.server
import json
import os
import socket
import ssl
import sys
import threading
import time
import tomllib
import urllib.request
from pathlib import Path

import asyncpg
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "cli"))

from lazarus import cli  # noqa: E402

from app.ingest import limits  # noqa: E402
from tests.helpers.dbf_writer import make_dbf  # noqa: E402

CLI_DIR = Path(__file__).resolve().parents[2] / "cli"


# --- servers -------------------------------------------------------------------

@pytest.fixture(scope="module")
def live_server():
    """The real app on 127.0.0.1:<free port>, with its own pools and lifespan."""
    import uvicorn

    from app.main import app
    from app.verifier import router as verifier_router
    from app.demo.ratelimit import RateLimiter

    verifier_router.export_limiter = RateLimiter(1000, 60)
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", lifespan="on"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    deadline = time.time() + 60
    while not server.started:
        if time.time() > deadline or not thread.is_alive():
            pytest.fail("test server did not start")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=30)


@pytest.fixture(scope="module")
def created():
    ids: list[str] = []
    yield ids
    dsn = os.environ.get("TEST_INGESTOR_DATABASE_URL")
    if not dsn or not ids:
        return

    async def clean():
        conn = await asyncpg.connect(dsn)
        try:
            for rid in ids:
                table = await conn.fetchval("SELECT target_table FROM lazarus_meta.resurrections WHERE id = $1::uuid", rid)
                if table:
                    await conn.execute(f'DROP TABLE IF EXISTS resurrected."{table}"')
                    await conn.execute("DELETE FROM lazarus_meta.resurrections WHERE id = $1::uuid", rid)
        finally:
            await conn.close()

    asyncio.run(clean())


class Stub(http.server.ThreadingHTTPServer):
    """A tiny server whose handler answers from `routes`: path -> (status, body, delay, headers)."""

    def __init__(self, routes, tls_context=None):
        self.routes = routes
        self.seen: list[dict] = []
        super().__init__(("127.0.0.1", 0), _Handler)
        if tls_context is not None:
            self.socket = tls_context.wrap_socket(self.socket, server_side=True)
        self.thread = threading.Thread(target=self.serve_forever, daemon=True)
        self.thread.start()

    def url(self, scheme="http"):
        return f"{scheme}://127.0.0.1:{self.server_address[1]}"

    def stop(self):
        self.shutdown()
        self.server_close()


class _Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        self.server.seen.append({"path": self.path, "headers": dict(self.headers)})
        route = self.server.routes.get(self.path.split("?")[0], (404, {"detail": "no route"}, 0, {}))
        status, body, delay, headers = route
        if delay:
            time.sleep(delay)
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    do_GET = do_POST = _answer


VERIFIED = {"resurrection_id": "11111111-1111-1111-1111-111111111111", "verification": {"round_trip_verified": True}}
PROOF = {"table": "stub", "table_record_count": 2, "table_checksum": "ab" * 32, "all_match": True, "certificate": {"seq": 9}}


def stub_routes(resurrect=(200, VERIFIED, 0, {}), proof=(200, PROOF, 0, {})):
    return {"/api/resurrect": resurrect, f"/api/resurrections/{VERIFIED['resurrection_id']}/proof": proof}


# --- helpers -------------------------------------------------------------------

def parish_file(tmp_path: Path, name="pbt_cli_parish.dbf", **kw) -> Path:
    p = tmp_path / name
    p.write_bytes(make_dbf(
        fields=[{"name": "NAME", "type": "C", "length": 12}, {"name": "CODE", "type": "C", "length": 5}],
        records=kw.get("records") or [{"NAME": "Ponce", "CODE": "00716"}, {"NAME": "Arecibo", "CODE": "00612"}],
        encoding=kw.get("encoding", "cp1252"), lang_driver_byte=kw.get("lang", 0x57),
    ))
    return p


def run(*argv) -> int:
    return cli.main([str(a) for a in argv])


# --- against the real server ---------------------------------------------------

def test_resurrect_writes_a_verified_certificate_and_exits_0(live_server, created, tmp_path, capsys):
    dbf = parish_file(tmp_path)
    out = tmp_path / "out" / "cert.json"
    assert run("resurrect", dbf, "--server", live_server, "--cert", out) == 0
    cert = json.loads(out.read_text())
    created.append(cert["resurrection_id"])
    assert cert["verified"] is True and cert["verification"]["round_trip_verified"] is True
    assert cert["proof"]["all_match"] is True and cert["proof"]["table_record_count"] == 2
    assert cert["proof"]["certificate"]["seq"] >= 1
    line = capsys.readouterr().out.strip()
    assert line.startswith("VERIFIED pbt_cli_parish.dbf -> resurrected.") and "2 rows" in line and str(out) in line

    # Refuses to overwrite without --force (exit 2, file unchanged); --force overwrites.
    before = out.read_bytes()
    assert run("resurrect", dbf, "--server", live_server, "--cert", out) == 2
    assert "exists; pass --force" in capsys.readouterr().err
    assert out.read_bytes() == before
    assert run("resurrect", dbf, "--server", live_server, "--cert", out, "--force") == 0
    assert json.loads(out.read_text())["already_resurrected"] is True


def test_resurrect_with_cpg(live_server, created, tmp_path):
    dbf = parish_file(tmp_path, "pbt_cli_koln.dbf", records=[{"NAME": "Köln", "CODE": "50667"}], encoding="cp437", lang=0)
    cpg = tmp_path / "PBT_CLI_KOLN.CPG"
    cpg.write_bytes(b"437")
    out = tmp_path / "koln.json"
    assert run("resurrect", dbf, "--cpg", cpg, "--server", live_server, "--cert", out) == 0
    cert = json.loads(out.read_text())
    created.append(cert["resurrection_id"])
    assert cert["proof"]["sidecars"][0]["declares"] == "cp437"


def test_a_file_the_server_refuses_exits_2_with_its_reason(live_server, tmp_path, capsys):
    bad = tmp_path / "pbt_cli_memo.dbf"
    bad.write_bytes(make_dbf(fields=[{"name": "NOTE", "type": "M", "length": 10}], records=[{"NOTE": "         1"}]))
    out = tmp_path / "memo.json"
    assert run("resurrect", bad, "--server", live_server, "--cert", out) == 2
    assert "HTTP 4" in capsys.readouterr().err
    assert not out.exists()


def test_verify_passes_on_the_export_and_fails_on_a_tampered_one(live_server, created, tmp_path, capsys):
    dbf = parish_file(tmp_path, "pbt_cli_export.dbf", records=[{"NAME": "Caguas", "CODE": "00725"}, {"NAME": "Arecibo", "CODE": "00612"}])
    out = tmp_path / "export.json"
    assert run("resurrect", dbf, "--server", live_server, "--cert", out) == 0
    rid = json.loads(out.read_text())["resurrection_id"]
    created.append(rid)
    sql = urllib.request.urlopen(f"{live_server}/api/resurrections/{rid}/export.sql", timeout=60).read()
    export = tmp_path / "export.sql"
    export.write_bytes(sql)
    capsys.readouterr()
    assert run("verify", dbf, export) == 0
    assert "RESULT: PASS" in capsys.readouterr().out
    assert sql.count(b"Arecibo") == 1
    export.write_bytes(sql.replace(b"Arecibo", b"Arecib0"))
    assert run("verify", dbf, export) == 1
    assert "RESULT: FAIL" in capsys.readouterr().out
    assert run("verify", dbf) == 2
    assert run("verify", tmp_path / "missing.dbf", export) == 2


# --- failure modes against stubs ------------------------------------------------

def test_a_failed_verification_exits_1(tmp_path):
    stub = Stub(stub_routes(resurrect=(200, {**VERIFIED, "verification": {"round_trip_verified": False}}, 0, {})))
    try:
        out = tmp_path / "c.json"
        assert run("resurrect", parish_file(tmp_path), "--server", stub.url(), "--cert", out) == 1
        assert json.loads(out.read_text())["verified"] is False
    finally:
        stub.stop()
    stub = Stub(stub_routes(proof=(200, {**PROOF, "all_match": False}, 0, {})))
    try:
        assert run("resurrect", parish_file(tmp_path), "--server", stub.url(), "--cert", tmp_path / "d.json") == 1
    finally:
        stub.stop()


@pytest.mark.parametrize("routes,message", [
    (stub_routes(resurrect=(500, {"detail": "Load error: boom"}, 0, {})), "HTTP 500"),
    (stub_routes(resurrect=(302, {}, 0, {"Location": "http://evil.example/x"})), "does not follow redirects"),
    (stub_routes(resurrect=(200, b"<html>not json</html>", 0, {})), "not JSON"),
    (stub_routes(resurrect=(200, {"nothing": True}, 0, {})), "no resurrection id"),
    (stub_routes(resurrect=(200, VERIFIED, 3, {})), "could not reach"),
])
def test_server_and_network_errors_exit_2(tmp_path, capsys, routes, message):
    stub = Stub(routes)
    try:
        out = tmp_path / "e.json"
        assert run("resurrect", parish_file(tmp_path), "--server", stub.url(), "--cert", out, "--timeout", "0.5") == 2
        assert message in capsys.readouterr().err
        assert not out.exists()
    finally:
        stub.stop()


def test_unreachable_server_exits_2(tmp_path):
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    assert run("resurrect", parish_file(tmp_path), "--server", f"http://127.0.0.1:{port}", "--cert", tmp_path / "x.json", "--timeout", "2") == 2


def test_token_comes_from_the_environment_only(tmp_path, monkeypatch, capsys):
    stub = Stub(stub_routes())
    try:
        monkeypatch.setenv("LAZARUS_TOKEN", "s3cret-token")
        assert run("resurrect", parish_file(tmp_path), "--server", stub.url(), "--cert", tmp_path / "t.json") == 0
        assert all(s["headers"].get("Authorization") == "Bearer s3cret-token" for s in stub.seen)
        captured = capsys.readouterr()
        assert "s3cret" not in captured.out + captured.err
        assert "s3cret" not in (tmp_path / "t.json").read_text()
    finally:
        stub.stop()
    assert run("resurrect", parish_file(tmp_path), "--server", stub.url(), "--cert", tmp_path / "u.json", "--token", "x") == 2


@pytest.mark.parametrize("argv", [
    ["resurrect", "{dbf}", "--cert", "{out}"],                                   # no --server
    ["resurrect", "{dbf}", "--server", "http://lazarus.example.org", "--cert", "{out}"],  # http off loopback
    ["resurrect", "{dbf}", "--server", "https://user:pw@lazarus.example.org", "--cert", "{out}"],
    ["resurrect", "{dbf}", "--server", "ftp://lazarus.example.org", "--cert", "{out}"],
    ["resurrect", "{dbf}", "--server", "https://lazarus.example.org", "--cert", "{out}", "--insecure"],
    ["resurrect", "{notdbf}", "--server", "https://lazarus.example.org", "--cert", "{out}"],
    ["resurrect", "{dbf}", "--server", "https://lazarus.example.org", "--cert", "{out}", "--timeout", "0"],
    ["bogus"],
    [],
])
def test_usage_errors_exit_2_without_network(tmp_path, argv):
    notdbf = tmp_path / "notes.txt"
    notdbf.write_text("x")
    dbf = parish_file(tmp_path)
    filled = [a.format(dbf=dbf, out=tmp_path / "o.json", notdbf=notdbf) for a in argv]
    assert cli.main(filled) == 2
    assert not (tmp_path / "o.json").exists()


def test_help_exits_0():
    assert cli.main(["--help"]) == 0


# --- TLS is always verified -----------------------------------------------------

def _self_signed(tmp_path: Path) -> tuple[Path, Path]:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID
    import ipaddress

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "lazarus-test")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = tmp_path / "cert.pem", tmp_path / "key.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return cert_path, key_path


def test_tls_is_verified_an_untrusted_certificate_exits_2(tmp_path, monkeypatch, capsys):
    cert_path, key_path = _self_signed(tmp_path)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert_path, key_path)
    stub = Stub(stub_routes(), tls_context=ctx)
    try:
        url = stub.url("https")
        assert run("resurrect", parish_file(tmp_path), "--server", url, "--cert", tmp_path / "a.json", "--timeout", "5") == 2
        assert "CERTIFICATE_VERIFY_FAILED" in capsys.readouterr().err
        # Trusting the certificate through the standard trust store variable (not a flag) makes it work.
        monkeypatch.setenv("SSL_CERT_FILE", str(cert_path))
        assert run("resurrect", parish_file(tmp_path), "--server", url, "--cert", tmp_path / "b.json", "--timeout", "5") == 0
    finally:
        stub.stop()


# --- packaging ------------------------------------------------------------------

def test_entry_point_and_limits():
    meta = tomllib.loads((CLI_DIR / "pyproject.toml").read_text())
    assert meta["project"]["scripts"] == {"lazarus": "lazarus.cli:main"}
    assert meta["project"]["dependencies"] == []
    assert cli.REQUEST_TIMEOUT_S == limits.CLI_REQUEST_TIMEOUT_S
    assert cli.MAX_RESPONSE_BYTES == limits.CLI_MAX_RESPONSE_BYTES
    assert cli.DBF_MAX_BYTES == limits.DBF_MAX_BYTES and cli.CPG_MAX_BYTES == limits.CPG_MAX_BYTES
    source = (CLI_DIR / "lazarus" / "cli.py").read_text()
    assert "CERT_NONE" not in source and "check_hostname" not in source and "_create_unverified_context" not in source


def test_vendored_verifier_is_tools_verify_py():
    tools = Path(os.environ.get("LAZARUS_TOOLS_DIR", "/tools")) / "verify.py"
    if not tools.is_file():
        pytest.skip("tools/ not mounted")
    assert (CLI_DIR / "lazarus" / "_verify.py").read_bytes() == tools.read_bytes()
