"""
backend/app/ingest/cpg.py

.cpg sidecars (spec 11 Task B). A .cpg names the code page of its .dbf. Its
contents are untrusted: at most CPG_MAX_BYTES, printable ASCII, and matched
against an allowlist. The text is never passed to codecs.lookup; only the
allowlisted codec names below ever reach a decoder.
"""
from __future__ import annotations

from pathlib import PurePath

from .limits import CPG_MAX_BYTES
from .security import IngestRejected

SOURCE_LABEL = "Sidecar-declared (.cpg)"

# Normalised .cpg text -> the codec Lazarus decodes with. Keys are compared after
# stripping whitespace, upper-casing and removing "-", "_" and spaces.
ALLOWLIST: dict[str, str] = {
    "UTF8": "utf-8",
    "65001": "utf-8",
    "1252": "cp1252",
    "CP1252": "cp1252",
    "WINDOWS1252": "cp1252",
    "ANSI1252": "cp1252",
    "437": "cp437",
    "CP437": "cp437",
    "OEM437": "cp437",
    "IBM437": "cp437",
    "850": "cp850",
    "CP850": "cp850",
    "OEM850": "cp850",
    "IBM850": "cp850",
    "852": "cp852",
    "CP852": "cp852",
    "OEM852": "cp852",
    "IBM852": "cp852",
    "866": "cp866",
    "CP866": "cp866",
    "OEM866": "cp866",
    "IBM866": "cp866",
    "1250": "cp1250",
    "CP1250": "cp1250",
    "WINDOWS1250": "cp1250",
    "ANSI1250": "cp1250",
    "LATIN1": "latin-1",
    "ISO88591": "latin-1",
    "88591": "latin-1",
    "28591": "latin-1",
    "L1": "latin-1",
}


def stem(name: str) -> str:
    """The case-folded file stem, from the last path component only."""
    base = PurePath(name.replace("\\", "/")).name
    return (base.rsplit(".", 1)[0] if "." in base else base).casefold()


def check_pair(dbf_name: str, sidecar_name: str, ext: str) -> None:
    """A sidecar must have the .dbf's stem and the expected extension (case-insensitive)."""
    if not sidecar_name.casefold().endswith(ext):
        raise IngestRejected(422, f"{sidecar_name!r} is not a {ext} file", f"{ext[1:]}_wrong_extension", source=f"upload:{sidecar_name}")
    if stem(sidecar_name) != stem(dbf_name):
        raise IngestRejected(
            422,
            f"The sidecar {sidecar_name!r} does not belong to {dbf_name!r}: a {ext} must have the same name as its .dbf",
            f"{ext[1:]}_stem_mismatch",
            source=f"upload:{sidecar_name}",
        )


def parse_cpg(data: bytes, name: str = "upload.cpg") -> str:
    """The allowlisted codec a .cpg declares, or IngestRejected."""
    source = f"upload:{name}"
    if len(data) > CPG_MAX_BYTES:
        raise IngestRejected(413, f"The .cpg is {len(data)} bytes; a .cpg holds one code page name and is at most {CPG_MAX_BYTES} bytes", "cpg_oversized", len(data), source)
    if data.startswith(b"\xef\xbb\xbf"):
        data = data[3:]
    if any(b < 0x20 and b not in (0x09, 0x0A, 0x0D) or b > 0x7E for b in data):
        raise IngestRejected(422, "The .cpg contains bytes that are not plain ASCII text", "cpg_not_text", len(data), source)
    text = data.decode("ascii").strip()
    if not text:
        raise IngestRejected(422, "The .cpg is empty", "cpg_empty", len(data), source)
    key = text.upper().replace("-", "").replace("_", "").replace(" ", "")
    codec = ALLOWLIST.get(key)
    if codec is None:
        # The reason never quotes the .cpg's text: it is untrusted and goes into security_events.
        raise IngestRejected(
            422,
            "The .cpg does not name a supported code page "
            "(utf-8, cp1252, cp437, cp850, cp852, cp866, cp1250, latin-1); nothing was imported",
            "cpg_unknown_codepage",
            len(data),
            source,
        )
    return codec
