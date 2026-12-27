"""Small read-only projections of the default visible chat branch."""

from __future__ import annotations

from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3


@contextmanager
def read_db(path: Path):
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        yield conn


def branch(conn: sqlite3.Connection, session_id: str) -> list[sqlite3.Row]:
    """Mirror the web default: deepest continuation, newest sibling on ties."""
    rows = conn.execute(
        "SELECT id, parent_message_id, role, created_at FROM messages "
        "WHERE session_id=? ORDER BY id",
        (session_id,),
    ).fetchall()
    children = {}
    depth = {}
    for row in reversed(rows):
        parent = row["parent_message_id"]
        length = depth.get(row["id"], 0) + 1
        if length > depth.get(parent, 0):
            depth[parent] = length
            children[parent] = row
    result, seen = [], set()
    key = None
    while key in children and key not in seen:
        seen.add(key)
        item = children[key]
        if item["role"] in ("assistant", "user"):
            result.append(item)
        key = item["id"]
    return result


def text_at(conn, session_id, mid, limit=16000):
    row = conn.execute(
        "SELECT substr(content,1,?) FROM messages WHERE session_id=? AND id=?",
        (limit, session_id, mid),
    ).fetchone()
    return row[0] if row else ""
