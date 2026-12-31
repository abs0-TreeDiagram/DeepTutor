"""Shared selection rules for the account memory and the knowledge forest."""

from __future__ import annotations

import json

from deeptutor.services.session.read_ranges import read_excerpts
from deeptutor.services.session.study_records import branch


def preferences(raw):
    try:
        data = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def sessions(conn):
    """Exclude private conversations and their side threads before reading message bodies."""
    fields = {r[1] for r in conn.execute("PRAGMA table_info(sessions)")}
    column = "preferences_json" if "preferences_json" in fields else "'{}'"
    active = "WHERE deleted_at IS NULL" if "deleted_at" in fields else ""
    shared = {}
    for row in conn.execute(
        f"SELECT id,title,updated_at,{column} FROM sessions {active} ORDER BY updated_at DESC"
    ):
        prefs = preferences(row[3])
        if prefs is None or prefs.get("archived") or prefs.get("session_kind") == "reply_tree":
            continue
        if prefs.get("lifelong_kind") == "branch" and prefs.get("lifelong_state") != "merged":
            continue
        shared[row["id"]] = (row["title"], prefs, row["updated_at"])
    return {
        sid: entry
        for sid, entry in shared.items()
        if (
            entry[1].get("session_kind") != "selection_tutor"
            or entry[1].get("parent_session_id") in shared
        )
    }


def pairs(conn, sid, prefs, message_ids=None):
    """Read only the requested positions when verifying a long-running topic."""
    blocked = set()
    if any(
        field[1] == "assistant_message_id" for field in conn.execute("PRAGMA table_info(turns)")
    ):
        blocked = {
            row[0]
            for row in conn.execute(
                "SELECT assistant_message_id FROM turns WHERE session_id=? AND status!='completed'",
                (sid,),
            )
        }
    if (
        prefs.get("lifelong_kind")
        and message_ids
        and len(message_ids) < 500
        and conn.execute("SELECT 1 FROM sqlite_master WHERE name='lifelong_path'").fetchone()
    ):
        placeholders = ",".join("?" for _ in message_ids)
        for mid, at, reply_id in conn.execute(
            "SELECT u.id,u.created_at,a.id FROM lifelong_path p "
            "JOIN lifelong_path q ON q.session_id=p.session_id AND q.pos=p.pos+1 "
            "JOIN messages u ON u.id=p.message_id AND u.session_id=p.session_id AND u.role='user' "
            "JOIN messages a ON a.id=q.message_id AND a.session_id=p.session_id AND a.role='assistant' "
            f"WHERE p.session_id=? AND p.message_id IN ({placeholders})",
            (sid, *message_ids),
        ):
            if reply_id not in blocked:
                yield {"id": mid, "created_at": at}, {"id": reply_id}
        return
    rows = branch(
        conn, sid, prefs.get("selected_branches"), lifelong=bool(prefs.get("lifelong_kind"))
    )
    for user, reply in zip(rows, rows[1:]):
        if user["role"] == "user" and reply["role"] == "assistant" and reply["id"] not in blocked:
            yield user, reply


def exchange(conn, sid, user, reply):
    """Read only evidence from a completed exchange. Never ingest scheduled prompts."""
    rows = conn.execute(
        "SELECT id,content,CASE WHEN json_valid(metadata_json) THEN json_object("
        "'turn_id',json_extract(metadata_json,'$.turn_id'),"
        "'cron_job_id',json_extract(metadata_json,'$.cron_job_id'),"
        "'source',json_extract(metadata_json,'$.source'),"
        "'read_ranges',json_extract(metadata_json,'$.read_ranges'),"
        "'request_snapshot',json_object("
        "'masterySessionMode',json_extract(metadata_json,'$.request_snapshot.masterySessionMode'),"
        "'masteryPathId',json_extract(metadata_json,'$.request_snapshot.masteryPathId'),"
        "'masteryPoints',json_extract(metadata_json,'$.request_snapshot.masteryPoints'))"
        ") ELSE metadata_json END FROM messages WHERE id IN (?,?) AND session_id=?",
        (user["id"], reply["id"], sid),
    )
    data = {mid: (text or "", preferences(raw)) for mid, text, raw in rows}
    if len(data) != 2:
        return None
    question, request = data[user["id"]]
    answer, response = data[reply["id"]]
    if any(
        info is None or info.get("cron_job_id") or info.get("source") == "cron"
        for info in (request, response)
    ):
        return None
    snapshot = request.get("request_snapshot") or {}
    if not isinstance(snapshot, dict) or snapshot.get("masterySessionMode") == "outline":
        return None
    marks = read_excerpts([dict(role="assistant", content=answer, metadata=response)])
    return question, answer, marks, snapshot, response.get("turn_id") or request.get("turn_id")
