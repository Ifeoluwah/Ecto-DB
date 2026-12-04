"""
backend/app/ingest/dbt.py

dBASE III memo files (.dbt), spec 11 Task D. Only dBASE III: 512-byte blocks,
block 0 is the header, each memo starts at a block boundary and ends at
0x1A 0x1A. The .dbt and the pointers in the .dbf are untrusted: every pointer is
bounds-checked against the file, nothing is read outside it, and any problem
refuses the whole file naming the row, the field and the offset.

dBASE IV .dbt (memo blocks that start FF FF 08 00) and FoxPro .fpt files are
refused with a clear message, never read as dBASE III.
"""
from __future__ import annotations

import struct

from .limits import DBT_BLOCK_SIZE, DBT_MAX_BYTES, MEMO_MAX_VALUE_BYTES

TERMINATOR = b"\x1a\x1a"
DBASE3_MEMO_VERSION = 0x83
DBASE4_BLOCK_MARK = b"\xff\xff\x08\x00"
# Version bytes of .dbf files whose memo file is not dBASE III.
OTHER_MEMO_DIALECTS = {
    0x8B: "dBASE IV with memo",
    0x8E: "dBASE IV with SQL table and memo",
    0xCB: "dBASE IV SQL table with memo",
    0xFB: "FoxBASE with memo",
    0xF5: "FoxPro 2.x with memo (.fpt)",
    0x30: "Visual FoxPro (.fpt)",
    0x31: "Visual FoxPro with autoincrement (.fpt)",
    0x32: "Visual FoxPro with varchar (.fpt)",
}


class MemoError(ValueError):
    """The memo file cannot be read faithfully; the message names row, field and offset."""


def check_memo_file(dbt: bytes, version: int) -> None:
    """File-level checks before any pointer is followed."""
    if version in OTHER_MEMO_DIALECTS:
        raise MemoError(
            f"the .dbf is {OTHER_MEMO_DIALECTS[version]} (version byte 0x{version:02X}); "
            "Lazarus reads only dBASE III memo files (.dbt with version byte 0x83)"
        )
    if version != DBASE3_MEMO_VERSION:
        raise MemoError(
            f"the .dbf has memo fields but version byte 0x{version:02X}, not 0x83 (dBASE III with memo); "
            "Lazarus reads only dBASE III memo files"
        )
    if len(dbt) > DBT_MAX_BYTES:
        raise MemoError(f"the .dbt is {len(dbt):,} bytes; the limit is {DBT_MAX_BYTES:,}")
    if len(dbt) < DBT_BLOCK_SIZE:
        raise MemoError(f"the .dbt is {len(dbt)} bytes, shorter than its {DBT_BLOCK_SIZE}-byte header block")


def pointer_of(raw: bytes) -> int | None:
    """The block number in an M field (ASCII digits, space padded); None for no memo."""
    text = raw.strip(b" \x00")
    if not text:
        return None
    if not text.isdigit():
        raise ValueError(f"memo pointer {raw!r} is not a block number")
    return int(text)


def read_memo(dbt: bytes, block: int, where: str) -> bytes:
    """The raw bytes of the memo at `block`, without its 0x1A 0x1A terminator."""
    offset = block * DBT_BLOCK_SIZE
    if block == 0:
        raise MemoError(f"{where}: memo pointer is block 0 (offset 0), which is the .dbt header block")
    if offset >= len(dbt):
        raise MemoError(f"{where}: memo pointer block {block} (offset {offset:,}) is past the end of the .dbt ({len(dbt):,} bytes)")
    if dbt[offset:offset + 4] == DBASE4_BLOCK_MARK:
        raise MemoError(f"{where}: the memo at offset {offset:,} is a dBASE IV memo block; Lazarus reads only dBASE III .dbt files")
    limit = min(len(dbt), offset + MEMO_MAX_VALUE_BYTES + len(TERMINATOR))
    end = dbt.find(TERMINATOR, offset, limit)
    if end == -1:
        if limit < len(dbt):
            raise MemoError(f"{where}: the memo at offset {offset:,} is longer than {MEMO_MAX_VALUE_BYTES:,} bytes")
        raise MemoError(f"{where}: the memo at offset {offset:,} runs past the end of the .dbt without its 0x1A 0x1A terminator")
    return dbt[offset:end]


class MemoWriter:
    """Builds a dBASE III .dbt: a 512-byte header block, then each memo in whole blocks."""

    def __init__(self) -> None:
        self.blocks = bytearray(DBT_BLOCK_SIZE)

    def add(self, text: str | None, encoding: str, field: str) -> bytes:
        """The 10-byte M field for `text` (spaces for no memo), appending the memo."""
        if text is None:
            return b" " * 10
        try:
            data = text.encode(encoding, errors="strict")
        except UnicodeEncodeError as exc:
            raise ValueError(f"field '{field}': cannot encode memo as {encoding}: {exc}") from None
        if TERMINATOR in data:
            raise ValueError(f"field '{field}': memo text contains 0x1A 0x1A and cannot be written to a dBASE III .dbt")
        block = len(self.blocks) // DBT_BLOCK_SIZE
        chunk = data + TERMINATOR
        chunk += b"\x00" * (-len(chunk) % DBT_BLOCK_SIZE)
        self.blocks += chunk
        return str(block).rjust(10).encode("ascii")

    def data(self) -> bytes:
        out = bytearray(self.blocks)
        struct.pack_into("<I", out, 0, len(out) // DBT_BLOCK_SIZE)  # next free block
        out[16] = 0x03  # dBASE III memo file
        return bytes(out)
