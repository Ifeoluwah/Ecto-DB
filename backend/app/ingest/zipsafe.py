"""
backend/app/ingest/zipsafe.py

Reading an uploaded .zip safely (spec 11 Task E). The archive and everything in
it is untrusted. Before anything is extracted, every entry is checked: entry
counts, name rules (no absolute paths, "..", drive letters, control characters,
over-long or duplicate names after case-folding), no symlinks, no encryption,
no nested archives, and the declared compression ratio. Extraction then
streams each entry into a fresh temporary directory under a sanitised name,
counting the bytes actually produced (never trusting the declared sizes) and
aborting at the per-entry, per-ratio and total limits. The directory is
always deleted afterwards, even on failure.

Only .dbf, .cpg and .dbt entries are read; every other entry is listed as
ignored, with the reason.
"""
from __future__ import annotations

import io
import re
import shutil
import stat
import tempfile
import zipfile
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Iterator

from . import limits
from .security import IngestRejected

READ_EXTENSIONS = (".dbf", ".cpg", ".dbt")
ARCHIVE_EXTENSIONS = (".zip", ".jar", ".7z", ".rar", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".zst", ".cab", ".arj", ".lzh")
ARCHIVE_MAGIC = (b"PK\x03\x04", b"PK\x05\x06", b"7z\xbc\xaf\x27\x1c", b"Rar!\x1a\x07", b"\x1f\x8b", b"BZh", b"\xfd7zXZ\x00")
CHUNK = 64 * 1024
_SAFE = re.compile(r"[^A-Za-z0-9._ ()-]")


@dataclass
class Entry:
    name: str          # sanitised base name, unique after case-folding
    original: str      # the name as stored in the zip (for messages)
    path: Path         # where it was extracted
    size: int          # bytes actually extracted


@dataclass
class Extracted:
    entries: list[Entry]
    ignored: list[dict] = field(default_factory=list)   # {"name", "reason"}

    def by_ext(self, ext: str) -> list[Entry]:
        return [e for e in self.entries if e.name.lower().endswith(ext)]


def _reject(reason: str, kind: str, size: int | None, source: str) -> IngestRejected:
    return IngestRejected(422, reason, kind, size, source)


def check_name(raw: str, source: str) -> str:
    """The entry's base name if its full path is safe; IngestRejected otherwise."""
    shown = raw.encode("utf-8", errors="replace")[:80].decode("utf-8", errors="replace")
    if len(raw.encode("utf-8", errors="surrogatepass")) > limits.ZIP_MAX_NAME_BYTES:
        raise _reject(f"a zip entry name is longer than {limits.ZIP_MAX_NAME_BYTES} bytes", "zip_name_too_long", None, source)
    if any(ord(c) < 0x20 or ord(c) == 0x7F for c in raw):
        raise _reject("a zip entry name contains control characters", "zip_bad_name", None, source)
    unified = raw.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified) or unified.startswith("//"):
        raise _reject(f"zip entry {shown!r} has an absolute path", "zip_absolute_path", None, source)
    parts = [p for p in unified.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise _reject(f"zip entry {shown!r} climbs out of the archive with '..'", "zip_slip", None, source)
    if any(re.match(r"^[A-Za-z]:", p) or ":" in p for p in parts):
        raise _reject(f"zip entry {shown!r} contains a drive letter or ':'", "zip_drive_letter", None, source)
    return parts[-1] if parts else ""


def sanitise(base: str) -> str:
    """A file-system-safe version of an already-checked base name."""
    clean = _SAFE.sub("_", base).strip(" .") or "entry"
    return clean[: limits.ZIP_MAX_NAME_BYTES]


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    mode = (info.external_attr >> 16) & 0xFFFF
    return info.create_system == 3 and stat.S_ISLNK(mode)


def plan(zf: zipfile.ZipFile, source: str) -> tuple[list[tuple[zipfile.ZipInfo, str]], list[dict]]:
    """Check every entry before extracting anything. Returns (entries to read, ignored)."""
    infos = zf.infolist()
    if len(infos) > limits.ZIP_MAX_ENTRIES:
        raise _reject(f"the zip has {len(infos)} entries; the limit is {limits.ZIP_MAX_ENTRIES}", "zip_too_many_entries", None, source)
    to_read: list[tuple[zipfile.ZipInfo, str]] = []
    ignored: list[dict] = []
    seen: dict[str, str] = {}
    declared_total = 0
    dbf_count = 0
    for info in infos:
        base = check_name(info.filename, source)
        if info.flag_bits & 0x1:
            raise _reject(f"zip entry {info.filename[:80]!r} is encrypted", "zip_encrypted", None, source)
        if _is_symlink(info):
            raise _reject(f"zip entry {info.filename[:80]!r} is a symbolic link", "zip_symlink", None, source)
        if info.is_dir() or not base:
            continue
        lower = base.lower()
        if lower.endswith(ARCHIVE_EXTENSIONS):
            raise _reject(f"zip entry {info.filename[:80]!r} is an archive; nested archives are not accepted", "zip_nested", None, source)
        folded = base.casefold()
        if folded in seen:
            raise _reject(
                f"zip entries {seen[folded][:80]!r} and {info.filename[:80]!r} have the same name once case is ignored",
                "zip_duplicate_name", None, source,
            )
        seen[folded] = info.filename
        if info.file_size > 0 and info.compress_size == 0 or (
            info.compress_size > 0 and info.file_size / info.compress_size > limits.ZIP_MAX_RATIO
        ):
            raise _reject(
                f"zip entry {info.filename[:80]!r} declares a compression ratio over {limits.ZIP_MAX_RATIO}:1",
                "zip_bomb_ratio", info.file_size, source,
            )
        declared_total += info.file_size
        if declared_total > limits.ZIP_MAX_TOTAL_UNCOMPRESSED:
            raise _reject(
                f"the zip declares more than {limits.ZIP_MAX_TOTAL_UNCOMPRESSED // limits.MB} MB uncompressed",
                "zip_bomb_total", declared_total, source,
            )
        if not lower.endswith(READ_EXTENSIONS):
            ignored.append({"name": info.filename, "reason": "not a .dbf, .cpg or .dbt"})
            continue
        if lower.endswith(".dbf"):
            dbf_count += 1
            if dbf_count > limits.ZIP_MAX_DBF_ENTRIES:
                raise _reject(f"the zip has more than {limits.ZIP_MAX_DBF_ENTRIES} .dbf files", "zip_too_many_dbf", None, source)
        to_read.append((info, base))
    return to_read, ignored


def _entry_cap(base: str) -> int:
    lower = base.lower()
    if lower.endswith(".cpg"):
        return limits.CPG_MAX_BYTES
    if lower.endswith(".dbt"):
        return limits.DBT_MAX_BYTES
    return limits.DBF_MAX_BYTES


@contextmanager
def extract(data: bytes, zip_name: str) -> Iterator[Extracted]:
    """Check and extract into a fresh temp directory; yields the entries; always cleans up."""
    source = f"zip:{zip_name[:120]}"
    if len(data) > limits.ZIP_MAX_BYTES:
        raise IngestRejected(413, f"the zip is larger than {limits.ZIP_MAX_BYTES // limits.MB} MB", "zip_oversized", len(data), source)
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except (zipfile.BadZipFile, ValueError, OSError):
        raise _reject("the upload is not a readable zip archive", "zip_unreadable", len(data), source) from None
    tmp = Path(tempfile.mkdtemp(prefix="lazarus-zip-"))
    try:
        with zf:
            to_read, ignored = plan(zf, source)
            entries: list[Entry] = []
            total = 0
            for info, base in to_read:
                name = sanitise(base)
                target = tmp / name
                # mkdtemp is private and names are unique after case-folding; never follow anything that exists.
                cap = min(_entry_cap(base), max(info.compress_size, 1) * limits.ZIP_MAX_RATIO)
                written = 0
                try:
                    with zf.open(info) as src, open(target, "xb") as out:
                        while True:
                            chunk = src.read(CHUNK)
                            if not chunk:
                                break
                            written += len(chunk)
                            total += len(chunk)
                            if written > cap:
                                kind = "zip_bomb_ratio" if cap < _entry_cap(base) else "zip_entry_oversized"
                                raise _reject(
                                    f"zip entry {info.filename[:80]!r} expands past its limit while extracting "
                                    f"({cap:,} bytes)", kind, written, source)
                            if total > limits.ZIP_MAX_TOTAL_UNCOMPRESSED:
                                raise _reject(
                                    f"the zip expands past {limits.ZIP_MAX_TOTAL_UNCOMPRESSED // limits.MB} MB while extracting",
                                    "zip_bomb_total", total, source)
                            if written == len(chunk) and chunk.startswith(ARCHIVE_MAGIC) and not base.lower().endswith(".dbt"):
                                raise _reject(f"zip entry {info.filename[:80]!r} is an archive inside the zip", "zip_nested", None, source)
                            out.write(chunk)
                except IngestRejected:
                    raise
                except (zipfile.BadZipFile, RuntimeError, NotImplementedError, EOFError, OSError, ValueError) as exc:
                    raise _reject(f"zip entry {info.filename[:80]!r} cannot be extracted ({type(exc).__name__})",
                                  "zip_bad_entry", None, source) from None
                entries.append(Entry(name=name, original=info.filename, path=target, size=written))
            yield Extracted(entries=entries, ignored=ignored)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def project_name(zip_name: str) -> str:
    """A project name from the zip's file name: its stem, printable, at most 80 characters."""
    stem = PurePosixPath(zip_name.replace("\\", "/")).name
    stem = stem[:-4] if stem.lower().endswith(".zip") else stem
    clean = " ".join("".join(c if c.isprintable() and c not in "<>\"'`" else " " for c in stem).split())
    return clean[:80] or "Imported archive"
