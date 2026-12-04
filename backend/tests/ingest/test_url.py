"""
Spec 11 Task F: paste a link. The network is mocked: fetch.resolve_host and
fetch.open_https are replaced, so every rule is tested without leaving the
machine. One extra test drives the real open_https against a local TLS server,
to show it connects to the given address and checks the certificate against
the host name (SNI), not the address.
"""
from __future__ import annotations

import datetime
import ipaddress
import json
import ssl
import socket
import threading
import time

import httpx
import pytest

from app.config import settings
from app.demo.ratelimit import RateLimiter
from app.ingest import fetch, limits
from app.ingest import router as ingest_router
from app.projects import router as projects_router
from tests.helpers.dbf_writer import make_dbf
from tests.ingest.test_zip import ledger, make_zip
from tests.projects.test_projects import cleanup
from tests.tools.conftest import drop_resurrection, pools  # noqa: F401

HOSTS = fetch.allowed_hosts(settings.ingest_url_allowed_hosts)
PUBLIC = "93.184.216.34"
DBF = make_dbf(fields=[{"name": "NAME", "type": "C", "length": 10}], records=[{"NAME": "Autauga"}, {"NAME": "Baldwin"}])


class Net:
    """A fake internet: DNS answers per host, and a response per (host, path)."""

    def __init__(self, dns=None, pages=None):
        self.dns = dns or {}
        self.pages = pages or {}
        self.opened: list[tuple[str, str, str]] = []

    def resolve(self, host):
        if host not in self.dns:
            raise socket.gaierror("no such host")
        return self.dns[host]

    def open(self, ip, host, target, connect_timeout, deadline):
        self.opened.append((ip, host, target))
        page = self.pages[(host, target)]
        if isinstance(page, Exception):
            raise page
        status, headers, body = page
        chunks = body if callable(body) else (lambda b=body: iter([b[i:i + 65536] for i in range(0, len(b), 65536)] or [b""]))
        return fetch.Response(status, {k.lower(): v for k, v in headers.items()}, chunks())


@pytest.fixture
def net(monkeypatch):
    n = Net()
    monkeypatch.setattr(fetch, "resolve_host", n.resolve)
    monkeypatch.setattr(fetch, "open_https", n.open)
    return n


@pytest.fixture(autouse=True)
def roomy_limiters(monkeypatch):
    monkeypatch.setattr(ingest_router, "client_limiter", RateLimiter(1000, 3600))
    monkeypatch.setattr(ingest_router, "global_limiter", RateLimiter(1000, 3600))
    monkeypatch.setattr(projects_router, "limiter", RateLimiter(1000, 60))


def client() -> httpx.AsyncClient:
    from app.main import app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", timeout=180)


async def paste(url: str):
    async with client() as c:
        return await c.post("/api/resurrect-url", json={"url": url})


async def last_event(rp) -> dict:
    async with rp.acquire() as conn:
        row = await conn.fetchrow("SELECT payload_snippet, blocked_reason FROM lazarus_audit.security_events "
                                  "WHERE event_type = 'ingest_rejected' ORDER BY seq DESC LIMIT 1")
    return {**json.loads(row["payload_snippet"]), "reason": row["blocked_reason"]}


def refused(kind, *needles):
    def check(exc_info):
        assert exc_info.value.kind == kind, (exc_info.value.kind, exc_info.value.reason)
        for n in needles:
            assert n in exc_info.value.reason, exc_info.value.reason
    return check


def run(url):
    return fetch.fetch(url, HOSTS)


# --- URL rules ----------------------------------------------------------------------

def test_default_allowlist_is_exact():
    assert HOSTS == frozenset(limits.URL_ALLOWED_HOSTS_DEFAULT)


@pytest.mark.parametrize("url,kind,needle", [
    ("https://evil.example/county.dbf", "url_host_not_allowed", "not on this server's allowlist"),
    ("https://census.gov.evil.example/county.dbf", "url_host_not_allowed", "allowlist"),
    ("https://sub.www2.census.gov/county.dbf", "url_host_not_allowed", "allowlist"),  # no wildcards
    ("http://www2.census.gov/county.dbf", "url_not_https", "only https://"),
    ("ftp://www2.census.gov/county.dbf", "url_not_https", "only https://"),
    ("https://10.0.0.5/county.dbf", "url_host_not_allowed", "allowlist"),  # a private IP literal
    ("https://169.254.169.254/latest/meta-data/", "url_host_not_allowed", "allowlist"),
    ("https://user:pw@www2.census.gov/county.dbf", "url_credentials", "credentials"),
    ("https://www2.census.gov:8443/county.dbf", "url_port", "port 443"),
    ("https://www2.census.gov\\@evil.example/x.dbf", "url_bad_chars", "backslashes"),
    ("https://www2.census.gov/" + "a" * limits.URL_MAX_LENGTH, "url_too_long", "longer than 2,048"),
])
def test_url_rules(net, url, kind, needle):
    with pytest.raises(fetch.IngestRejected) as exc:
        run(url)
    refused(kind, needle)(exc)
    assert net.opened == []  # nothing was fetched


def test_port_443_explicit_is_allowed(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.pages[("www2.census.gov", "/x.dbf")] = (200, {}, DBF)
    assert run("https://www2.census.gov:443/x.dbf").kind == "dbf"


# --- DNS ----------------------------------------------------------------------------

@pytest.mark.parametrize("answer,label", [
    (["127.0.0.1"], "loopback"),
    (["10.1.2.3"], "private"),
    (["192.168.0.10"], "private"),
    (["169.254.169.254"], "link-local"),
    (["::1"], "loopback"),
    (["::ffff:127.0.0.1"], "loopback"),
    (["::ffff:169.254.169.254"], "link-local"),
    (["fe80::1"], "link-local"),
    (["fc00::1"], "private"),
    (["224.0.0.1"], "multicast"),
    (["0.0.0.0"], "unspecified"),
    (["100.64.0.1"], "not a public address"),
    ([PUBLIC, "10.0.0.1"], "private"),  # ANY bad address refuses
])
def test_a_host_resolving_to_a_non_public_address_is_refused(net, answer, label):
    net.dns["www2.census.gov"] = answer
    net.pages[("www2.census.gov", "/x.dbf")] = (200, {}, DBF)
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/x.dbf")
    refused("url_private_address", label)(exc)
    assert net.opened == []


def test_it_connects_to_the_checked_address_with_the_host_name(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.pages[("www2.census.gov", "/geo/county.dbf?x=1")] = (200, {}, DBF)
    got = run("https://www2.census.gov/geo/county.dbf?x=1#frag")
    assert net.opened == [(PUBLIC, "www2.census.gov", "/geo/county.dbf?x=1")]
    assert (got.kind, got.resolved_ip, got.final_url) == ("dbf", PUBLIC, "https://www2.census.gov/geo/county.dbf?x=1#frag")


# --- redirects ----------------------------------------------------------------------

def test_a_redirect_to_a_host_off_the_allowlist_is_refused(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.pages[("www2.census.gov", "/x.dbf")] = (302, {"Location": "https://evil.example/x.dbf"}, b"")
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/x.dbf")
    refused("url_host_not_allowed", "evil.example")(exc)


def test_each_redirect_is_resolved_and_checked_again(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.dns["naciscdn.org"] = ["127.0.0.1"]  # rebinding: an allowlisted name pointing inwards
    net.pages[("www2.census.gov", "/x.dbf")] = (301, {"Location": "https://naciscdn.org/x.dbf"}, b"")
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/x.dbf")
    refused("url_private_address", "loopback")(exc)
    net.pages[("www2.census.gov", "/y.dbf")] = (307, {"Location": "http://naciscdn.org/y.dbf"}, b"")
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/y.dbf")
    refused("url_not_https")(exc)


def test_at_most_three_redirects(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    for i in range(5):
        net.pages[("www2.census.gov", f"/r{i}")] = (302, {"Location": f"/r{i + 1}"}, b"")
    net.pages[("www2.census.gov", "/r3")] = (200, {}, DBF)
    got = run("https://www2.census.gov/r0")
    assert got.redirects == [f"https://www2.census.gov/r{i}" for i in (1, 2, 3)]
    net.pages[("www2.census.gov", "/r3")] = (302, {"Location": "/r4"}, b"")
    net.pages[("www2.census.gov", "/r4")] = (200, {}, DBF)
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/r0")
    refused("url_too_many_redirects", "more than 3")(exc)


# --- the body ------------------------------------------------------------------------

def test_an_oversized_stream_is_aborted(net, monkeypatch):
    monkeypatch.setattr(limits, "URL_MAX_BYTES", 100_000)
    net.dns["www2.census.gov"] = [PUBLIC]
    sent = []

    def endless():
        while True:
            sent.append(65536)
            yield b"\x03" * 65536

    net.pages[("www2.census.gov", "/big.dbf")] = (200, {}, endless)
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/big.dbf")
    refused("url_oversized")(exc)
    assert sum(sent) <= 100_000 + 65536  # stopped at the cap, never read the rest
    net.pages[("www2.census.gov", "/declared.dbf")] = (200, {"Content-Length": str(10**9)}, DBF)
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/declared.dbf")
    refused("url_oversized")(exc)


def test_a_slow_response_hits_the_total_timeout(net, monkeypatch):
    monkeypatch.setattr(limits, "URL_TOTAL_TIMEOUT_S", 0.3)
    net.dns["www2.census.gov"] = [PUBLIC]

    def slow():
        for _ in range(20):
            time.sleep(0.1)
            yield b"\x03" * 10

    net.pages[("www2.census.gov", "/slow.dbf")] = (200, {}, slow)
    t0 = time.monotonic()
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/slow.dbf")
    refused("url_timeout")(exc)
    assert time.monotonic() - t0 < 1.5
    net.pages[("www2.census.gov", "/hang.dbf")] = TimeoutError("connect timed out")
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/hang.dbf")
    refused("url_timeout")(exc)


@pytest.mark.parametrize("body", [b"<!doctype html><html>Not found</html>" * 3, b"id,name\n1,Autauga\n" * 5, b"%PDF-1.7" + bytes(100), b""])
def test_a_body_that_is_not_a_dbf_or_zip_is_refused(net, body):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.pages[("www2.census.gov", "/county.dbf")] = (200, {"Content-Type": "application/dbf"}, body)
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/county.dbf")
    refused("url_not_dbf", "first bytes")(exc)


def test_http_errors_are_refused(net):
    net.dns["www2.census.gov"] = [PUBLIC]
    net.pages[("www2.census.gov", "/gone.dbf")] = (404, {}, b"")
    with pytest.raises(fetch.IngestRejected) as exc:
        run("https://www2.census.gov/gone.dbf")
    refused("url_http_status", "HTTP 404")(exc)


# --- API -------------------------------------------------------------------------------

async def test_a_pasted_dbf_is_resurrected_with_its_provenance(pools, net):
    ip, rp = pools
    net.dns["raw.githubusercontent.com"] = [PUBLIC]
    net.pages[("raw.githubusercontent.com", "/a/b/pbt_url_county.dbf")] = (302, {"Location": "/a/c/pbt_url_county.dbf"}, b"")
    net.pages[("raw.githubusercontent.com", "/a/c/pbt_url_county.dbf")] = (200, {}, DBF)
    r = await paste("https://raw.githubusercontent.com/a/b/pbt_url_county.dbf")
    assert r.status_code == 200, r.text
    body = r.json()
    try:
        assert body["kind"] == "file" and body["verification"]["round_trip_verified"] is True
        prov = {"kind": "url", "url": "https://raw.githubusercontent.com/a/b/pbt_url_county.dbf",
                "final_url": "https://raw.githubusercontent.com/a/c/pbt_url_county.dbf",
                "resolved_ip": PUBLIC, "redirects": ["https://raw.githubusercontent.com/a/c/pbt_url_county.dbf"]}
        assert body["provenance"] == prov
        async with client() as c:
            assert (await c.get(f"/api/resurrections/{body['resurrection_id']}")).json()["provenance"] == prov
            proof = (await c.get(f"/api/resurrections/{body['resurrection_id']}/proof")).json()
            assert proof["provenance"] == prov
            manifest = (await c.get(f"/api/resurrections/{body['resurrection_id']}/manifest")).json()
        src = next(g for g in manifest["@graph"] if g.get("lazarus:sha256") and "lazarus:retrievedFrom" in g)
        assert src["lazarus:retrievedFrom"]["resolved_ip"] == PUBLIC
        from app.tools.catalog import read_certificate
        from app.tools.context import ToolContext
        cert = await read_certificate(ToolContext(ip, rp, settings.sample_data_dir), body["resurrection_id"])
        assert cert["provenance"] == prov
    finally:
        await drop_resurrection(ip, body["table_name"], body["resurrection_id"])


async def test_a_pasted_zip_becomes_a_project(pools, net):
    ip, _ = pools
    net.dns["naciscdn.org"] = [PUBLIC]
    net.pages[("naciscdn.org", "/pbt_url_bundle.zip")] = (200, {}, make_zip([("pbt_url_ledger.dbf", ledger())]))
    r = await paste("https://naciscdn.org/pbt_url_bundle.zip")
    assert r.status_code == 201, r.text
    body = r.json()
    try:
        assert body["kind"] == "project" and body["summary"] == "1 of 1 verified"
        async with client() as c:
            one = (await c.get(f"/api/resurrections/{body['results'][0]['resurrection_id']}")).json()
        assert one["provenance"]["kind"] == "zip" and one["provenance"]["retrieved"]["resolved_ip"] == PUBLIC
    finally:
        await cleanup(ip, [body["project_id"]])


async def test_api_refusals_are_recorded(pools, net):
    _, rp = pools
    net.dns["www2.census.gov"] = ["127.0.0.1"]
    r = await paste("https://www2.census.gov/x.dbf")
    assert r.status_code == 422 and "loopback" in r.json()["detail"]
    ev = await last_event(rp)
    assert ev["kind"] == "url_private_address" and ev["source"] == "url:https://www2.census.gov/x.dbf"
    r = await paste("https://evil.example/x.dbf")
    assert r.status_code == 422 and (await last_event(rp))["kind"] == "url_host_not_allowed"


async def test_rate_limits_and_flags(pools, net, monkeypatch):
    monkeypatch.setattr(ingest_router, "client_limiter", RateLimiter(limits.URL_RATE_PER_CLIENT, limits.URL_RATE_WINDOW_S))
    for _ in range(limits.URL_RATE_PER_CLIENT):
        assert (await paste("https://evil.example/x.dbf")).status_code == 422
    r = await paste("https://evil.example/x.dbf")
    assert r.status_code == 429 and "Retry-After" in r.headers
    monkeypatch.setattr(ingest_router, "client_limiter", RateLimiter(1000, 3600))
    monkeypatch.setattr(ingest_router, "global_limiter", RateLimiter(2, 3600))
    assert (await paste("https://evil.example/a.dbf")).status_code == 422
    assert (await paste("https://evil.example/b.dbf")).status_code == 422
    assert (await paste("https://evil.example/c.dbf")).status_code == 429
    monkeypatch.setattr(settings, "ingest_url", False)
    r = await paste("https://www2.census.gov/x.dbf")
    assert r.status_code == 403 and "INGEST_URL" in r.json()["detail"]
    monkeypatch.setattr(settings, "ingest_url", True)
    monkeypatch.setattr(ingest_router, "global_limiter", RateLimiter(1000, 3600))
    monkeypatch.setattr(settings, "ingest_zip", False)
    net.dns["naciscdn.org"] = [PUBLIC]
    net.pages[("naciscdn.org", "/z.zip")] = (200, {}, make_zip([("pbt_url_z.dbf", ledger())]))
    r = await paste("https://naciscdn.org/z.zip")
    assert r.status_code == 403 and "INGEST_ZIP" in r.json()["detail"]
    assert limits.URL_RATE_PER_CLIENT == 5 and limits.URL_RATE_WINDOW_S == 3600


def test_limits_are_the_spec_values():
    assert (limits.URL_MAX_LENGTH, limits.URL_MAX_REDIRECTS, limits.URL_MAX_BYTES) == (2048, 3, 50 * limits.MB)
    assert (limits.URL_CONNECT_TIMEOUT_S, limits.URL_TOTAL_TIMEOUT_S) == (10.0, 30.0)


# --- the real connection: exact address, SNI and certificate checked against the host name ---

def test_open_https_connects_to_the_address_and_checks_the_host_name(tmp_path, monkeypatch):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "files.example.org")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("files.example.org")]), critical=False)
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .sign(key, hashes.SHA256()))
    cert_path, key_path = tmp_path / "c.pem", tmp_path / "k.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    try:
        srv = socket.socket()
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 443))
    except OSError:
        pytest.skip("cannot bind port 443 here")
    srv.listen(2)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert_path, key_path)
    seen = {}

    def serve():
        for _ in range(2):
            try:
                conn, _ = srv.accept()
                tls = ctx.wrap_socket(conn, server_side=True)
                request = tls.recv(4096).decode()
                seen["request"] = request
                tls.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello")
                tls.close()
            except (ssl.SSLError, OSError):
                continue

    threading.Thread(target=serve, daemon=True).start()
    try:
        # Not trusted: refused.
        with pytest.raises(ssl.SSLError):
            fetch.open_https("127.0.0.1", "files.example.org", "/x.dbf", 5, time.monotonic() + 5)
        # Trusted via the standard trust store variable: the name is checked, the address is used as given.
        monkeypatch.setenv("SSL_CERT_FILE", str(cert_path))
        resp = fetch.open_https("127.0.0.1", "files.example.org", "/x.dbf", 5, time.monotonic() + 5)
        assert resp.status == 200 and b"".join(resp.chunks) == b"hello"
        resp.close()
        assert seen["request"].startswith("GET /x.dbf HTTP/1.1") and "Host: files.example.org" in seen["request"]
    finally:
        srv.close()
