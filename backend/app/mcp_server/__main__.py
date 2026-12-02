"""Entry point: `python -m app.mcp_server`. Stdio transport; logs go to stderr only."""
from __future__ import annotations

import logging
import sys

from .server import mcp


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
