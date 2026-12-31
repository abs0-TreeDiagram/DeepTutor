"""Private feedback on selected passages. Only display text enters the sample."""

from __future__ import annotations

import asyncio
from contextlib import closing, contextmanager
import hashlib
import json
from pathlib import Path
import sqlite3
import time

from deeptutor.multi_user.paths import get_account_path_service
from deeptutor.services.session.study_records import read_db
from deeptutor.utils.secret_files import ensure_private_directory, ensure_private_file


def database() -> Path:
    return get_account_path_service().get_user_root() / "teaching-feedback.sqlite3"


@contextmanager
def transaction(path: Path):
    ensure_private_directory(path.parent)
    with closing(sqlite3.connect(path, timeout=5)) as db:
        ensure_private_file(path)
        db.row_factory = sqlite3.Row
        db.executescript("""
            CREATE TABLE IF NOT EXISTS samples(
                id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT, message TEXT,
                quote TEXT, rating TEXT, reason TEXT DEFAULT '', snapshot TEXT,
                created REAL, revision INTEGER DEFAULT 1, report INTEGER,
                UNIQUE(session, message, quote)
            );
            CREATE TABLE IF NOT EXISTS reports(
                id INTEGER PRIMARY KEY AUTOINCREMENT, created REAL, summary TEXT,
                evidence TEXT, valid INTEGER DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS schedule(
                id INTEGER PRIMARY KEY, enabled INTEGER DEFAULT 0,
                last_night INTEGER DEFAULT 0, job TEXT, expires REAL DEFAULT 0,
                error TEXT DEFAULT ''
            );
            INSERT OR IGNORE INTO schedule(id) VALUES(1);
        """)
        with db:
            db.execute("BEGIN IMMEDIATE")
            yield db


def _snapshot(rows: list[dict]) -> dict:
    if not rows or rows[0]["role"] != "assistant":
        raise LookupError
    reply = rows[0]
    question = rows[1] if len(rows) > 1 and rows[1]["role"] == "user" else {}
    request = (question.get("metadata") or {}).get("request_snapshot") or {}
    turn = (reply.get("metadata") or {}).get("model_turn") or {}
    points = request.get("masteryPoints") or []
    system = turn.get("system")
    route = turn.get("route") or {}
    return {
        "reply": reply.get("content") or "",
        "question": question.get("content") or "",
        "prior": [
            {"role": m["role"], "text": (m.get("content") or "")[-1600:]}
            for m in reversed(rows[2:])
            if m["role"] in {"assistant", "user"}
        ],
        "course": request.get("masteryPathId") or "",
        "stage": request.get("masterySessionMode") or "",
        "points": [p["name"] for p in points if isinstance(p, dict) and p.get("name")],
        "model": route.get("model") or (request.get("llmSelection") or {}).get("model_id") or "",
        # Keep a stable version marker when the original prompt is available.
        # Never copy the system prompt, reasoning, private instructions or tools.
        "prompt": (
            hashlib.sha256(system.encode()).hexdigest()[:12]
            if isinstance(system, str) and system
            else ""
        ),
    }


def _local_sample(path: Path, session: str, message: str) -> dict:
    # Follow this answer's own ancestors, even when another version is now active.
    # Fetching an entire main timeline here makes the cost grow with every turn.
    rows = []
    with read_db(path) as db:
        for index in range(4):
            row = db.execute(
                """SELECT role,content,parent_message_id,
                   CASE WHEN ? < 2 AND json_valid(metadata_json) THEN
                     json_extract(metadata_json, '$.model_turn.route.model', '$.model_turn.system',
                         '$.request_snapshot.masteryPathId', '$.request_snapshot.masterySessionMode',
                         '$.request_snapshot.masteryPoints', '$.request_snapshot.llmSelection.model_id')
                   END AS details
                   FROM messages WHERE session_id=? AND id=?""",
                (index, session, message),
            ).fetchone()
            if not row:
                break
            model, system, course, stage, points, selected = (
                json.loads(row["details"]) if row["details"] else (None,) * 6
            )
            rows.append(
                {
                    "role": row["role"],
                    "content": row["content"],
                    "metadata": {
                        "model_turn": {"route": {"model": model}, "system": system},
                        "request_snapshot": {
                            "masteryPathId": course,
                            "masterySessionMode": stage,
                            "masteryPoints": points,
                            "llmSelection": {"model_id": selected},
                        },
                    },
                }
            )
            message = row["parent_message_id"]
            if not message:
                break
    return _snapshot(rows)


async def snapshot(store, session: str, message: str) -> dict:
    if not await store.get_session(session):
        raise LookupError
    if getattr(store, "db_path", None):
        return await asyncio.to_thread(_local_sample, store.db_path, session, message)
    rows = await store.get_messages_for_context(session, message)
    if not rows or str(rows[-1].get("id")) != message:
        raise LookupError
    return _snapshot(rows[-4:][::-1])


def _invalidate(db, sample_id: int) -> None:
    # Withdraw analyses that explicitly relied on the changed sample. All other
    # examples in the invalidated batch become eligible for analysis again.
    reports = db.execute(
        """SELECT r.id FROM reports r, json_each(r.evidence) e
           WHERE valid=1 AND e.value=?""",
        (sample_id,),
    ).fetchall()
    for row in reports:
        db.execute("UPDATE reports SET valid=0,summary='' WHERE id=?", (row[0],))
        db.execute("UPDATE samples SET report=NULL WHERE report=?", (row[0],))


def record(path: Path, session: str, message: str, quote: str, rating: str, context: dict):
    with transaction(path) as db:
        row = db.execute(
            "SELECT id,rating,reason FROM samples WHERE session=? AND message=? AND quote=?",
            (session, message, quote),
        ).fetchone()
        if row:
            if row["rating"] != rating:
                _invalidate(db, row["id"])
                db.execute(
                    "UPDATE samples SET rating=?,revision=revision+1 WHERE id=?",
                    (rating, row["id"]),
                )
            return {"id": row["id"], "reason": row["reason"], "previous": row["rating"]}
        cursor = db.execute(
            """INSERT INTO samples(session,message,quote,rating,snapshot,created)
               VALUES(?,?,?,?,?,?)""",
            (session, message, quote, rating, json.dumps(context, ensure_ascii=False), time.time()),
        )
        return {"id": cursor.lastrowid, "reason": "", "previous": None}


def edit(path: Path, sample_id: int, changes: dict | None):
    with transaction(path) as db:
        row = db.execute("SELECT * FROM samples WHERE id=?", (sample_id,)).fetchone()
        if not row:
            raise LookupError
        if changes is not None and all(row[k] == v for k, v in changes.items()):
            return
        _invalidate(db, sample_id)
        if changes is None:
            db.execute("DELETE FROM samples WHERE id=?", (sample_id,))
        else:
            db.execute(
                "UPDATE samples SET rating=?,reason=?,revision=revision+1 WHERE id=?",
                (
                    changes.get("rating", row["rating"]),
                    changes.get("reason", row["reason"]),
                    sample_id,
                ),
            )


def overview(path: Path, offset: int, report_offset: int):
    with transaction(path) as db:
        status = db.execute("SELECT * FROM schedule WHERE id=1").fetchone()
        total, pending = db.execute("SELECT count(*),count(*)-count(report) FROM samples").fetchone()
        records = [
            dict(row)
            for row in db.execute(
                """SELECT id,session,message,quote,rating,reason,created,report,
                   json_extract(snapshot,'$.question') question,
                   json_extract(snapshot,'$.model') model,
                   json_extract(snapshot,'$.prompt') prompt,
                   json_extract(snapshot,'$.course') course,
                   json_extract(snapshot,'$.stage') stage,
                   json_extract(snapshot,'$.points') points
                   FROM samples ORDER BY id DESC LIMIT 20 OFFSET ?""",
                (offset,),
            )
        ]
        for record in records:
            record["points"] = json.loads(record["points"] or "[]")
        reports = [
            {**dict(row), "evidence": json.loads(row["evidence"])}
            for row in db.execute(
                "SELECT * FROM reports WHERE valid=1 ORDER BY id DESC LIMIT 5 OFFSET ?",
                (report_offset,),
            )
        ]
        return {
            "enabled": bool(status["enabled"]),
            "running": bool(status["job"] and status["expires"] > time.time()),
            "error": status["error"],
            "pending": pending,
            "total": total,
            "records": records,
            "reports": reports,
            "report_total": db.execute("SELECT count(*) FROM reports WHERE valid=1").fetchone()[0],
        }


def detail(path: Path, sample_id: int):
    with transaction(path) as db:
        row = db.execute("SELECT * FROM samples WHERE id=?", (sample_id,)).fetchone()
        if not row:
            raise LookupError
        return {**dict(row), "snapshot": json.loads(row["snapshot"])}


def set_schedule(path: Path, enabled: bool):
    with transaction(path) as db:
        db.execute("UPDATE schedule SET enabled=? WHERE id=1", (enabled,))
