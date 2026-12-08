"""Export legacy SQLite allowlist rows as JSONL arguments for tgcloud run."""

import argparse
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


def payload(rows: list[dict]) -> str:
    return json.dumps({"action": "import", "rows": rows}, ensure_ascii=True, separators=(",", ":"))


def export(source: Path, destination: Path) -> None:
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        rows = [dict(row) for row in connection.execute(
            "SELECT chat_id, chat_title, is_whitelisted, updated_at FROM tracked_chats ORDER BY chat_id"
        )]

    batch: list[dict] = []
    lines: list[str] = []
    for row in rows:
        if not -(2**53) < row["chat_id"] < 0 or row["is_whitelisted"] not in (0, 1):
            raise ValueError(f"Invalid Telegram chat or whitelist flag: {row['chat_id']}")
        # Leave room for quoting and npm's command wrapper on Windows.
        if batch and (len(batch) == 50 or len(payload([*batch, row])) > 3500):
            lines.append(payload(batch))
            batch = []
        batch.append(row)
    if batch:
        lines.append(payload(batch))

    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("x", encoding="ascii", newline="\n") as output:
        for line in lines:
            print(line, file=output)
    allowed = sum(row["is_whitelisted"] for row in rows)
    print(f"Exported {len(rows)} chats ({allowed} allowed) in {len(lines)} batches to {destination}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("--out", type=Path, default=Path("data/tracked-chats.tgcloud.jsonl"))
    args = parser.parse_args()
    try:
        export(args.database, args.out)
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"Export failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
