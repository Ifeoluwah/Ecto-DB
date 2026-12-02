"""
backend/app/privacy/pii.py

Redaction of common personal identifiers from text that is about to be sent
to the configured LLM endpoint (roadmap claim 5). Stored values are never
changed; this only produces a redacted copy for the model payload.

Detected kinds: EMAIL, SSN (US), NINO (UK National Insurance number),
NHS (UK NHS number, Modulus 11 checked), PHONE.

Detection is deliberately biased towards over-redaction: a false positive only
costs label quality, while a false negative would leak an identifier.
Known gap: an unseparated 10-digit number without a leading '+' or '0', in a
field whose name gives no hint, is not treated as a phone number.
"""
from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Finding:
    kind: str  # EMAIL | SSN | NINO | NHS | PHONE


def _placeholder(kind: str) -> str:
    return f"[REDACTED:{kind}]"


# Digit runs must not touch another digit or a decimal point, so that values
# such as "-086.6464395" or "+32.5322367" (coordinates) are left alone.
_NB = r"(?<![\d.])"   # not preceded by digit or '.'
_NA = r"(?![\d.])"    # not followed by digit or '.'

_EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}")

_SSN = re.compile(
    _NB + r"(?!000|666|9\d\d)\d{3}([- ])(?!00)\d{2}\1(?!0000)\d{4}" + _NA
)

# Prefix letters: first excludes D F I Q U V; second excludes D F I O Q U V;
# prefixes BG GB NK KN TN NT ZZ are never issued.
_NINO = re.compile(
    r"(?<![A-Za-z0-9])(?!BG|GB|NK|KN|TN|NT|ZZ)"
    r"[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]"
    r"(?![A-Za-z0-9])",
    re.IGNORECASE,
)

_NHS_CANDIDATE = re.compile(_NB + r"(\d{3})([ -]?)(\d{3})\2(\d{4})" + _NA)

_PHONE_PATTERNS = [
    # International: +CC then 2-5 groups, separators space or dash (no dots,
    # so "+32.5322367" is not a phone number).
    re.compile(r"(?<![\d+])\+\d{1,3}(?:[ \-]?\(?\d{1,4}\)?){2,5}" + _NA),
    # (555) 123-4567
    re.compile(r"\(\d{3}\)\s?\d{3}[ .\-]\d{4}" + _NA),
    # 555-123-4567, 555.123.4567, 555 123 4567
    re.compile(_NB + r"\d{3}([ .\-])\d{3}\1\d{4}" + _NA),
    # UK national: 020 7946 0958, 07700 900123, 01632960123
    re.compile(r"(?<![\d.+])0\d{2,4} ?\d{3,4} ?\d{3,4}" + _NA),
]


def nhs_checksum_ok(digits: str) -> bool:
    """UK NHS number Modulus 11 check on exactly 10 digits."""
    if len(digits) != 10 or not digits.isdigit():
        return False
    total = sum(int(d) * w for d, w in zip(digits[:9], range(10, 1, -1)))
    check = 11 - (total % 11)
    if check == 11:
        check = 0
    if check == 10:
        return False
    return check == int(digits[9])


def _digit_count(s: str) -> int:
    return sum(ch.isdigit() for ch in s)


def redact(value: str) -> tuple[str, list[Finding]]:
    """Return (redacted copy, findings). Patterns applied most-specific first."""
    findings: list[Finding] = []
    text = value

    def _sub(pattern: re.Pattern, kind: str, accept=lambda m: True) -> None:
        nonlocal text

        def repl(m: re.Match) -> str:
            if not accept(m):
                return m.group(0)
            findings.append(Finding(kind))
            return _placeholder(kind)

        text = pattern.sub(repl, text)

    _sub(_EMAIL, "EMAIL")
    _sub(_SSN, "SSN")
    _sub(_NINO, "NINO")
    _sub(
        _NHS_CANDIDATE,
        "NHS",
        lambda m: nhs_checksum_ok(m.group(1) + m.group(3) + m.group(4)),
    )
    for i, pattern in enumerate(_PHONE_PATTERNS):
        if i == 0:
            _sub(pattern, "PHONE", lambda m: 7 <= _digit_count(m.group(0)) <= 15)
        elif i == 3:
            _sub(pattern, "PHONE", lambda m: 10 <= _digit_count(m.group(0)) <= 11)
        else:
            _sub(pattern, "PHONE")
    return text, findings


_NAME_HINTS: list[tuple[str, tuple[str, ...], tuple[str, ...]]] = [
    # (kind, prefixes of the letters-only upper-cased name, substrings)
    ("PHONE", ("PHONE", "TEL", "FAX", "MOBILE", "CELL"), ("PHONE",)),
    ("EMAIL", (), ("EMAIL",)),
    ("SSN",   (), ("SSN",)),
    ("NINO",  (), ("NINO",)),
    ("NHS",   (), ("NHS",)),
]


def field_name_suggests_pii(name: str) -> str | None:
    """Return the PII kind a field name suggests (e.g. TEL_NO -> PHONE), or None."""
    letters = re.sub(r"[^A-Z]", "", name.upper())
    for kind, prefixes, substrings in _NAME_HINTS:
        if any(letters.startswith(p) for p in prefixes):
            return kind
        if any(s in letters for s in substrings):
            return kind
    return None


def redact_sample(field_name: str, value: str) -> tuple[str, list[Finding]]:
    """Redact one sample value. A name-hinted field's value is withheld entirely."""
    hinted = field_name_suggests_pii(field_name)
    if hinted is not None:
        return _placeholder(hinted), [Finding(hinted)]
    return redact(value)
