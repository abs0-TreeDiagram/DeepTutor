"""Small read-only projections of the visible chat branch."""

from __future__ import annotations

from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3


@contextmanager
def read_db(path: Path):
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        yield conn


def branch(
    conn: sqlite3.Connection,
    session_id: str,
    selections: dict | None = None,
    *,
    lifelong: bool = False,
) -> list[sqlite3.Row]:
    """Respect explicit choices, otherwise follow the deepest, newest continuation."""
    if (
        lifelong
        and conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='lifelong_path'"
        ).fetchone()
    ):
        path = conn.execute(
            "SELECT m.id, m.parent_message_id, m.role, m.created_at FROM lifelong_path p "
            "JOIN messages m ON m.id=p.message_id AND m.session_id=p.session_id "
            "WHERE p.session_id=? AND m.role IN ('user','assistant') ORDER BY p.pos",
            (session_id,),
        ).fetchall()
        return path
    rows = conn.execute(
        "SELECT id, parent_message_id, role, created_at FROM messages "
        "WHERE session_id=? ORDER BY id",
        (session_id,),
    ).fetchall()
    children = {}
    depth = {}
    selected = {}
    choices = selections if isinstance(selections, dict) else {}
    for row in reversed(rows):
        parent = row["parent_message_id"]
        if str(choices.get("null" if parent is None else str(parent))) == str(row["id"]):
            selected[parent] = row
        length = depth.get(row["id"], 0) + 1
        if length > depth.get(parent, 0):
            depth[parent] = length
            children[parent] = row
    result, seen = [], set()
    key = None
    while key in children and key not in seen:
        seen.add(key)
        item = selected.get(key, children[key])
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
