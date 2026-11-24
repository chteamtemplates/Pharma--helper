from __future__ import annotations

import argparse
from .stages import list_pipeline_stages


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="pharma-pipeline",
        description="Pharma-Helper offline ingestion pipeline (Phase 7 scaffold).",
    )
    parser.add_argument(
        "--list-stages",
        action="store_true",
        help="Print the 7 pipeline stages and exit.",
    )
    args = parser.parse_args()

    if args.list_stages:
        print(" -> ".join(list_pipeline_stages()))
        return 0

    parser.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
