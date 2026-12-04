"""
backend/app/ingest/limits.py

Every ingest limit in one place (spec 11 P6). Tests import these names; the
reasons are in docs/security-ingest.md.
"""
from __future__ import annotations

MB = 1024 * 1024

# Uploads (unchanged from spec 02; the pipeline's MAX_UPLOAD_BYTES is this value).
DBF_MAX_BYTES = 50 * MB

# Task A: browser header peek (mirrored in frontend/src/lib/peek.ts).
PEEK_MAX_DESCRIPTOR_BYTES = 65_535
PEEK_MAX_FIELDS = 255

# Task B: .cpg sidecar.
CPG_MAX_BYTES = 64

# Task C: CLI per-request timeout (seconds) and response cap; backend/cli/lazarus/cli.py mirrors these.
CLI_REQUEST_TIMEOUT_S = 300
CLI_MAX_RESPONSE_BYTES = 32 * MB

# Task D: dBASE III memo (.dbt).
DBT_BLOCK_SIZE = 512
DBT_MAX_BYTES = 50 * MB
MEMO_MAX_VALUE_BYTES = 1 * MB

# Task E: zip to project.
ZIP_MAX_BYTES = 50 * MB
ZIP_MAX_DBF_ENTRIES = 20
ZIP_MAX_ENTRIES = 60
ZIP_MAX_TOTAL_UNCOMPRESSED = 200 * MB
ZIP_MAX_RATIO = 100
ZIP_MAX_NAME_BYTES = 255

# Task F: paste a link.
URL_MAX_LENGTH = 2_048
URL_MAX_REDIRECTS = 3
URL_MAX_BYTES = 50 * MB
URL_CONNECT_TIMEOUT_S = 10.0
URL_TOTAL_TIMEOUT_S = 30.0
URL_RATE_PER_CLIENT = 5
URL_RATE_WINDOW_S = 3600.0
URL_RATE_GLOBAL = 50
URL_ALLOWED_HOSTS_DEFAULT = (
    "www2.census.gov",
    "naciscdn.org",
    "raw.githubusercontent.com",
    "historicengland.org.uk",
)
