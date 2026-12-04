// The header-peek parity fixture, typed. header_peek_fixtures.json is written by
// backend/scripts/make_header_peek_fixtures.py from the server's own parser (the real
// sample headers and the facts parse_dbf reports); backend/tests/parsers/
// test_header_peek_fixtures.py checks it against the backend copy. Tests only.
import FIXTURE_JSON from "./header_peek_fixtures.json";

export type Fixture = {
  file: string;
  size: number;
  header_b64: string;
  expected: {
    rows: number;
    columns: number;
    version: number;
    last_updated: string | null;
    language_driver_byte: number;
    declared: string | null;
  };
};

export const FIXTURES: Fixture[] = FIXTURE_JSON;

export const bytesOf = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (c: string) => c.charCodeAt(0));
