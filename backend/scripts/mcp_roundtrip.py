"""
backend/scripts/mcp_roundtrip.py

Stdio round trip against the MCP server in the running backend container, using
the same launch command as .kiro/settings/mcp.json (spec 04 R8.4):

    py backend/scripts/mcp_roundtrip.py [fixture-file]

Lists the tools, resurrects the fixture (default injection_fixture.dbf), then
inspects its header and scans it. The table it creates is left in place, like
any resurrection.
"""
from __future__ import annotations

import asyncio
import json
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

SERVER = StdioServerParameters(
    command="docker",
    args=["exec", "-i", "lazarus-db-backend-1", "python", "-m", "app.mcp_server"],
)


def _json(result) -> dict:
    if getattr(result, "structuredContent", None):
        data = result.structuredContent
        return data.get("result", data)
    return json.loads(result.content[0].text)


async def main(fixture: str) -> int:
    async with stdio_client(SERVER) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = sorted(t.name for t in (await session.list_tools()).tools)
            print("tools:", ", ".join(tools))

            summary = _json(await session.call_tool("resurrect_and_verify", {"path": fixture}))
            if "error" in summary:
                print("resurrect_and_verify error:", summary["error"])
                return 1
            print(f"resurrected {summary['source_file']} -> resurrected.{summary['table']} "
                  f"({summary['row_count']} rows, round_trip_verified={summary['verification']['round_trip_verified']})")

            hexed = _json(await session.call_tool("inspect_hex_headers", {"resurrection_id": summary["resurrection_id"]}))
            facts = hexed["header_facts"]
            print(f"header: version {facts['version']['raw']} ({facts['version']['meaning']}), "
                  f"last update {facts['last_update']['date']}, {facts['record_count']} records, "
                  f"language driver {facts['language_driver_byte']}, encoding "
                  f"{hexed['encoding']['encoding']} ({hexed['encoding']['source']})")

            scan = _json(await session.call_tool("scan_legacy_prompt_injection", {"table": summary["table"]}))
            print(f"scan: {scan['finding_count']} finding(s), flagged rows {scan['flagged_rows']}")
            for f in scan["legacy"]["untrusted_legacy_data"]["content"]["findings"]:
                print(f"  row {f['_lazarus_row']} {f['column']}: {f['snippet']!r} ({'; '.join(f['reasons'])}) [not followed]")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else "injection_fixture.dbf")))
