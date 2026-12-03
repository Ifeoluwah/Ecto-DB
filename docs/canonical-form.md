# The canonical form and table checksum

Lazarus DB's hash-based verification rests on one number per resurrected table: the **table checksum**. It is the SHA-256 of a single, exactly specified serialisation (the canonical form) of every record. Lazarus computes it twice:
- from the records it parsed out of the `.dbf`;
- from the table it reads back out of Postgres.

The two must be equal for the Resurrection Certificate to pass the checksum check.

This page is the complete specification. [`tools/verify.py`](../tools/verify.py) is an independent implementation in about 350 lines of standard-library Python, sharing no code with Lazarus. Anyone can write another one from this page.

## 1. Records from the `.dbf`

**Header.**
- Bytes 0–31 hold, little-endian: the version (byte 0), the record count (uint32 at 4), the header length (uint16 at 8) and the record length (uint16 at 10).
- Field descriptors follow in 32-byte blocks from offset 32 until a `0x0D` byte. Each block holds:
  - the name: bytes 0–10, NUL-terminated, ASCII, trimmed;
  - the type: byte 11;
  - the length: byte 16;
  - the decimal count: byte 17.
- Only field types `C`, `N`, `F`, `D` and `L` are supported. A file with any other type, memo (`M`) included, is refused rather than partly loaded.

**Records.**
- Records start at the header length, one every record-length bytes, for the header's record count.
- Byte 0 of each record is the deletion flag: `*` means deleted. Deleted records are kept, never dropped.
- Fields follow in descriptor order, each `length` bytes wide.

**Decoding.** Each field's bytes are decoded strictly with the file's encoding, and a byte that does not decode is an error, never a replacement character. The verified SQL export records the encoding in its header (`-- Encoding: cp1252 (Header-Extracted)`). Lazarus resolves it in this order:
1. an override chosen at upload;
2. the language-driver byte (offset 29), if it is a known code page;
3. strict UTF-8, if the record bytes decode as UTF-8 and contain any byte above `0x7F`;
4. otherwise `cp1252`.

## 2. Normalised values

Every record becomes a set of typed values, one per field, named by the field name in lower case.

| Type | Rule |
|---|---|
| `C` | The decoded text with trailing spaces and NULs removed. A NUL left inside is an error. An empty value stays the empty string `""`; it is not null. |
| `N`, `F` | Text with surrounding spaces removed. Blank means null. Otherwise it becomes an exact decimal (Python `decimal.Decimal(text)`, which also accepts exponent forms such as `2.14314221291e-01`). Never a binary float. |
| `D` | Text with surrounding spaces removed. Blank or `00000000` means null. Otherwise it becomes the date `YYYY-MM-DD`, from characters 1–4, 5–6 and 7–8. |
| `L` | The single character exactly: `T` `t` `Y` `y` → true; `F` `f` `N` `n` → false; `?` or a space → null. |

**Fallback.** If any value in a column fails its rule (for example an `N` field holding `x2`, or an impossible date), the whole column keeps its decoded text unconverted, untrimmed for `N`/`F`/`D`/`L`, and is stored as text. No value is ever turned into null because it did not convert.

**Two more columns per record:**
- `_lazarus_row`: the record's 1-based position in the file (an integer);
- `_lazarus_deleted`: its deletion flag (a boolean).

## 3. The serialisation

1. Order the records by `_lazarus_row`, ascending.
2. Write each record as a JSON object whose keys are the data columns in field order (lower-case names), then `_lazarus_row`, then `_lazarus_deleted`.
3. Write values as follows:
   - **null**: `null`.
   - **text**: a JSON string. Non-ASCII characters are written as themselves, not as `\u` escapes. Only `"`, `\` and control characters below U+0020 are escaped, as Python's `json` module does with `ensure_ascii=False`: `\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, and `\u00XX` for the rest.
   - **decimal**: a JSON *string* holding the number in plain fixed-point notation with its own scale, never an exponent: `"12.50"`, `"40000"`, `"0.214314221291"` (Python `format(d, "f")`). `12.50` and `12.5` are different values; `4E+4` and `40000` are the same.
   - **date**: a JSON string `"YYYY-MM-DD"`.
   - **boolean**: `true` or `false`.
   - **`_lazarus_row`**: a JSON integer.
4. Join the records into one JSON array with no whitespace at all: separators `,` and `:`, and no spaces or newlines.
5. Encode the array as UTF-8. The table checksum is the SHA-256 of those bytes, in lower-case hex.

In Python, steps 1–5 are:

```python
json.dumps(records_in_row_order, default=canonical_value, ensure_ascii=False, separators=(",", ":"))
```

`canonical_value` turns a decimal into `format(d, "f")` and a date into `d.isoformat()`. A minimal example, one record with `name = "Ponce"`, `code = 716.00` (an `N` value) and `born = 1947-01-02`:

```
[{"name":"Ponce","code":"716.00","born":"1947-01-02","_lazarus_row":1,"_lazarus_deleted":false}]
```

## 4. Values read back from the export

The verified SQL export carries the same values as Postgres text in `COPY ... FROM stdin` format:
- `\N` is null;
- backslash escapes (`\\`, `\t`, `\n`, `\r`, `\b`, `\f`, `\v`, octal `\NNN`, hex `\xHH`) are decoded;
- columns are separated by tabs and rows by newlines;
- the block ends with `\.` on its own line.

Each value is typed by its column's type in the export's `CREATE TABLE`:
- `numeric` becomes a decimal (Postgres writes it in fixed point with the stored scale);
- `date` becomes a date;
- `boolean` (`t`/`f`) becomes true/false;
- `integer` becomes an integer;
- `text` stays text.

Those values, serialised as in section 3, give the same table checksum.
