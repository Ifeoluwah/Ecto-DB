"""
backend/app/ingest/fetch.py

Fetching a pasted link (spec 11 Task F), with server-side request forgery
defences. Every rule is checked for the first URL and again for every redirect:

- https only, port 443 only, no credentials, at most URL_MAX_LENGTH characters;
- the host must exactly match the configured allowlist (no wildcards, no IP literals);
- Lazarus resolves the name itself and refuses if ANY address is private,
  loopback, link-local (including 169.254.169.254), multicast, reserved,
  unspecified or otherwise not global, including IPv4-mapped IPv6 forms;
- it then connects to that exact address, with SNI and Host set to the name,
  so a second DNS answer cannot redirect the connection (DNS rebinding);
- at most URL_MAX_REDIRECTS redirects; only 200 is accepted at the end;
- the body is streamed with a hard URL_MAX_BYTES cap, a connect timeout and a
  total deadline; the content is accepted only by its first bytes (a .dbf
  header or a zip signature), never by Content-Type or extension.

resolve_host() and open_https() are the only functions that touch the network;
tests replace them.
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import time
import urllib.parse
from dataclasses import dataclass, field
from typing import Callable, Iterator

from . import limits
from .security import IngestRejected

DBF_VERSIONS = {0x02, 0x03, 0x04, 0x05, 0x30, 0x31, 0x32, 0x43, 0x63, 0x83, 0x8B, 0x8E, 0xCB, 0xF5, 0xFB}
ZIP_MAGIC = b"PK\x03\x04"
REDIRECTS = {301, 302, 303, 307, 308}


@dataclass
class Response:
    status: int
    headers: dict[str, str]          # lower-cased names
    chunks: Iterator[bytes]
    close: Callable[[], None] = lambda: None


@dataclass
class Fetched:
    data: bytes
    kind: str                         # "dbf" | "zip"
    url: str                          # as pasted
    final_url: str
    resolved_ip: str
    redirects: list[str] = field(default_factory=list)

    def provenance(self) -> dict:
        return {"kind": "url", "url": self.url, "final_url": self.final_url,
                "resolved_ip": self.resolved_ip, "redirects": self.redirects}


def _no(reason: str, kind: str, url: str, size: int | None = None) -> IngestRejected:
    return IngestRejected(422, reason, kind, size, f"url:{url[:300]}")


def allowed_hosts(setting: str) -> frozenset[str]:
    return frozenset(h.strip().lower() for h in setting.split(",") if h.strip())


def check_url(url: str, hosts: frozenset[str]) -> urllib.parse.SplitResult:
    """Syntax rules and the allowlist. Returns the parsed URL."""
    if len(url) > limits.URL_MAX_LENGTH:
        raise _no(f"the link is longer than {limits.URL_MAX_LENGTH:,} characters", "url_too_long", url)
    if any(c.isspace() or ord(c) < 0x20 or c == "\\" for c in url) or not url.isascii():
        raise _no("the link contains spaces, control characters, backslashes or non-ASCII characters", "url_bad_chars", url)
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
    except ValueError:
        raise _no("the link is not a valid URL", "url_invalid", url) from None
    if parts.scheme.lower() != "https":
        raise _no("only https:// links are accepted", "url_not_https", url)
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise _no("links with credentials are not accepted", "url_credentials", url)
    if port not in (None, 443):
        raise _no("only port 443 is accepted", "url_port", url)
    host = (parts.hostname or "").lower()
    if not host:
        raise _no("the link has no host", "url_invalid", url)
    if host not in hosts:
        raise _no(f"the host {host!r} is not on this server's allowlist", "url_host_not_allowed", url)
    return parts


def _bad_address(ip: ipaddress._BaseAddress) -> str | None:
    if isinstance(ip, ipaddress.IPv6Address):
        for embedded in (ip.ipv4_mapped, ip.sixtofour, ip.teredo[1] if ip.teredo else None):
            if embedded is not None:
                reason = _bad_address(embedded)
                if reason:
                    return f"{reason} (inside {ip})"
    for attr, label in (("is_unspecified", "unspecified"), ("is_loopback", "loopback"), ("is_link_local", "link-local"),
                        ("is_private", "private"), ("is_multicast", "multicast"), ("is_reserved", "reserved")):
        if getattr(ip, attr):
            return label
    if not ip.is_global:
        return "not a public address"
    return None


def resolve_host(host: str) -> list[str]:
    """Every address the name resolves to (network)."""
    infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


def check_addresses(host: str, addresses: list[str], url: str) -> str:
    if not addresses:
        raise _no(f"{host!r} does not resolve", "url_dns", url)
    for a in addresses:
        try:
            ip = ipaddress.ip_address(a.split("%", 1)[0])
        except ValueError:
            raise _no(f"{host!r} resolved to an unreadable address", "url_dns", url) from None
        reason = _bad_address(ip)
        if reason:
            raise _no(f"{host!r} resolves to {ip}, a {reason} address; refused", "url_private_address", url)
    return addresses[0]


def open_https(ip: str, host: str, target: str, connect_timeout: float, deadline: float) -> Response:
    """GET target from exactly `ip`, with TLS SNI, certificate check and Host set to `host` (network)."""
    raw = socket.create_connection((ip, 443), timeout=connect_timeout)
    try:
        tls = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
    except Exception:
        raw.close()
        raise
    # Every read waits at most until the total deadline; the loop below also checks it after each chunk.
    tls.settimeout(max(0.1, deadline - time.monotonic()))
    conn = http.client.HTTPSConnection(host, 443, timeout=max(0.1, deadline - time.monotonic()))
    conn.sock = tls  # already connected to the checked address; http.client will not connect again
    conn.request("GET", target, headers={"Host": host, "User-Agent": "LazarusDB-fetch/1",
                                         "Accept": "*/*", "Accept-Encoding": "identity"})
    resp = conn.getresponse()

    def chunks() -> Iterator[bytes]:
        while True:
            if deadline - time.monotonic() <= 0:
                raise TimeoutError("total timeout")
            chunk = resp.read(64 * 1024)
            if not chunk:
                return
            yield chunk

    return Response(resp.status, {k.lower(): v for k, v in resp.getheaders()}, chunks(), conn.close)


def sniff(data: bytes) -> str | None:
    """'dbf' or 'zip' by the first bytes, else None."""
    if data.startswith(ZIP_MAGIC):
        return "zip"
    if len(data) >= 32 and data[0] in DBF_VERSIONS:
        hl = int.from_bytes(data[8:10], "little")
        rl = int.from_bytes(data[10:12], "little")
        if 1 <= data[2] <= 12 and 1 <= data[3] <= 31 and hl >= 65 and rl >= 2 and (len(data) <= hl or data[hl - 1] == 0x0D):
            return "dbf"
    return None


def fetch(url: str, hosts: frozenset[str]) -> Fetched:
    """Follow the rules above; return the body and where it really came from, or IngestRejected."""
    start = time.monotonic()
    deadline = start + limits.URL_TOTAL_TIMEOUT_S
    current = url
    redirects: list[str] = []
    while True:
        parts = check_url(current, hosts)
        host = parts.hostname.lower()
        try:
            addresses = resolve_host(host)
        except (OSError, UnicodeError):
            raise _no(f"{host!r} does not resolve", "url_dns", url) from None
        ip = check_addresses(host, addresses, url)
        target = urllib.parse.urlunsplit(("", "", parts.path or "/", parts.query, ""))
        if time.monotonic() > deadline:
            raise _no(f"the download took longer than {limits.URL_TOTAL_TIMEOUT_S:g} s", "url_timeout", url)
        try:
            resp = open_https(ip, host, target, limits.URL_CONNECT_TIMEOUT_S, deadline)
        except IngestRejected:
            raise
        except (TimeoutError, socket.timeout):
            raise _no("the server did not answer in time", "url_timeout", url) from None
        except ssl.SSLError as exc:
            raise _no(f"TLS check failed for {host!r} ({exc.__class__.__name__})", "url_tls", url) from None
        except (OSError, http.client.HTTPException) as exc:
            raise _no(f"could not fetch the link ({exc.__class__.__name__})", "url_network", url) from None
        try:
            if resp.status in REDIRECTS:
                location = resp.headers.get("location")
                if not location:
                    raise _no("a redirect without a Location header", "url_bad_redirect", url)
                if len(redirects) >= limits.URL_MAX_REDIRECTS:
                    raise _no(f"more than {limits.URL_MAX_REDIRECTS} redirects", "url_too_many_redirects", url)
                current = urllib.parse.urljoin(current, location)
                redirects.append(current[: limits.URL_MAX_LENGTH])
                continue
            if resp.status != 200:
                raise _no(f"the server answered HTTP {resp.status}", "url_http_status", url)
            declared = resp.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > limits.URL_MAX_BYTES:
                raise _no(f"the file is larger than {limits.URL_MAX_BYTES // limits.MB} MB", "url_oversized", url, int(declared))
            body = bytearray()
            try:
                for chunk in resp.chunks:
                    body += chunk
                    if len(body) > limits.URL_MAX_BYTES:
                        raise _no(f"the file is larger than {limits.URL_MAX_BYTES // limits.MB} MB", "url_oversized", url, len(body))
                    if time.monotonic() > deadline:
                        raise _no(f"the download took longer than {limits.URL_TOTAL_TIMEOUT_S:g} s", "url_timeout", url, len(body))
            except IngestRejected:
                raise
            except (TimeoutError, socket.timeout):
                raise _no(f"the download took longer than {limits.URL_TOTAL_TIMEOUT_S:g} s", "url_timeout", url, len(body)) from None
            except (OSError, http.client.HTTPException) as exc:
                raise _no(f"the download failed ({exc.__class__.__name__})", "url_network", url, len(body)) from None
            data = bytes(body)
            kind = sniff(data)
            if kind is None:
                raise _no("the link is not a .dbf or a .zip (checked by its first bytes)", "url_not_dbf", url, len(data))
            return Fetched(data, kind, url, current, ip, redirects)
        finally:
            resp.close()


def filename_for(final_url: str, kind: str) -> str:
    """A safe file name from the URL's last path segment, with the right extension."""
    import re
    path = urllib.parse.urlsplit(final_url).path
    base = urllib.parse.unquote(path.rsplit("/", 1)[-1])
    base = re.sub(r"[^A-Za-z0-9._ ()-]", "_", base).strip(" .")[:120] or "download"
    ext = "." + kind
    return base if base.lower().endswith(ext) else f"{base.rsplit('.', 1)[0] if '.' in base else base}{ext}"
