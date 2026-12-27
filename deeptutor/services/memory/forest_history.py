"""Bounded learning history scan. Only durable, visible exchanges are eligible."""

from __future__ import annotations

import hashlib
import json

from deeptutor.services.memory.snapshot.adapters import _iter_chat_dbs
from deeptutor.services.session.study_records import branch, read_db, text_at


def _key(*parts):
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


def _in_range(at, options):
    return (options.get("since") or 0) <= at <= (options.get("until") or float("inf"))


def _matches(options, *texts):
    query = (options.get("query") or "").strip().casefold()
    return not query or any(query in text.casefold() for text in texts if text)


def _courses(db):
    if not db.exists():
        return {}
    with read_db(db) as conn:
        return dict(
            conn.execute("SELECT path_id,goal FROM mastery_topic_meta WHERE status='active'")
        )


def _attempts(conn, sid):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='assessment_attempts'").fetchone():
        return {}
    data = {}
    for row in conn.execute(
        "SELECT turn_id,result,knowledge_point_id,json_extract(assessment_json,'$.question') AS question "
        "FROM assessment_attempts WHERE session_id=? AND turn_id<>''",
        (sid,),
    ):
        data.setdefault(row["turn_id"], []).append(
            f"{row['knowledge_point_id']} {str(row['question'] or '')[:480]} ({row['result']})"
        )
    return data


def _chats(db, prefix, courses, options, seen, wanted):
    if not db.exists():
        return
    with read_db(db) as conn:
        sessions = {
            row["id"]: (row["title"], json.loads(row["preferences_json"] or "{}"))
            for row in conn.execute(
                "SELECT id,title,preferences_json FROM sessions WHERE deleted_at IS NULL "
                "ORDER BY updated_at DESC"
            )
        }
        for sid, (title, prefs) in sessions.items():
            if prefs.get("archived") or (prefs.get("session_kind") or "") not in (
                "",
                "selection_tutor",
            ):
                continue
            side = prefs.get("session_kind") == "selection_tutor"
            if side:
                parent = sessions.get(prefs.get("parent_session_id"))
                if not parent or parent[1].get("session_kind") or parent[1].get("archived"):
                    continue
                title, prefs = parent
            cap = prefs.get("capability") or "chat"
            if cap not in ("chat", "mastery_path", "deep_solve", "ask_questions"):
                continue
            path = prefs.get("mastery_path_id")
            if (path or cap == "mastery_path") and path not in courses:
                continue
            kind = "侧边对话" if side else "精通之路" if path else "普通对话"
            source = f"{kind} · {title or courses.get(path) or '未命名'}"
            rows = branch(conn, sid)
            attempts = None
            for user, reply in zip(rows, rows[1:]):
                if user["role"] != "user" or reply["role"] != "assistant":
                    continue
                at = user["created_at"]
                if not _in_range(at, options):
                    continue
                mid = user["id"]
                # A regenerated tutor reply changes the source, not the learner's study turn.
                identity = _key(prefix, sid, mid, at)
                origin = identity + "." + str(reply["id"])
                if identity in seen or (wanted is not None and origin not in wanted):
                    continue
                meta = conn.execute(
                    "SELECT json_extract(metadata_json,'$.turn_id'), "
                    "json_extract(metadata_json,'$.request_snapshot.masteryPathId'),"
                    "json_extract(metadata_json,'$.request_snapshot.masteryPoints'),"
                    "json_extract(metadata_json,'$.request_snapshot.masterySessionMode') "
                    "FROM messages WHERE id=? AND json_valid(metadata_json)",
                    (mid,),
                ).fetchone()
                if meta and (meta[3] == "outline" or (meta[1] and meta[1] not in courses)):
                    continue
                size = 16000 if wanted else 1600
                question = text_at(conn, sid, mid, size)
                answer = text_at(conn, sid, reply["id"], size)
                evidence = ""
                if meta and (path or meta[1]):
                    if attempts is None:
                        attempts = _attempts(conn, sid)
                    evidence = " ".join([meta[2] or "", *attempts.get(meta[0], [])]).strip()
                if not (question.strip() or evidence) or not (answer.strip() or evidence):
                    continue
                if not _matches(options, source, question, answer, evidence):
                    continue
                yield (
                    dict(
                        origin=origin,
                        at=at,
                        source=source,
                        session_id=prefix + sid,
                        message_id=str(mid),
                    ),
                    question,
                    answer,
                    evidence,
                )


def _projects(db, prefix, courses, options, seen, wanted):
    if not courses:
        return
    with read_db(db) as conn:
        if not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name='project_workspaces'"
        ).fetchone():
            return
        for path, kp, raw in conn.execute("SELECT path_id,kp_id,state FROM project_workspaces"):
            if path not in courses:
                continue
            state = json.loads(raw)
            # Closing a project ends the discussion. Only archiving its course
            # excludes that discussion from history.
            source = f"项目 · {state['name']}"
            rows = state["messages"]
            for index in range(0, len(rows) - 1, 2):
                user, tutor = rows[index : index + 2]
                at = user["at"]
                origin = _key(prefix, path, kp, index, at)
                if origin in seen or (wanted is not None and origin not in wanted):
                    continue
                if not _in_range(at, options) or not _matches(
                    options, source, user["content"], tutor["content"]
                ):
                    continue
                # Uploads and private file bodies never enter the maintenance prompt.
                size = 16000 if wanted else 1600
                yield (
                    dict(
                        origin=origin,
                        at=at,
                        source=source,
                        session_id=f"{prefix}project:{path}:{kp}",
                        message_id=str(index + 1),
                    ),
                    user["content"][:size],
                    tutor["content"][:size],
                    "已提交评阅" if user.get("action") == "grade" else "讨论",
                )


def scan(options=None, seen=(), wanted=None, *, limit=12):
    result = {}
    excluded = set(seen)
    for prefix, chat in _iter_chat_dbs():
        db = chat.parent / "workspace" / "learning" / "mastery" / "mastery.sqlite3"
        courses = _courses(db)
        for provider, path in ((_chats, chat), (_projects, db)):
            for row in provider(path, prefix, courses, options or {}, excluded, wanted):
                result[row[0]["origin"]] = row
                if (wanted is not None and len(result) == len(wanted)) or len(result) >= limit:
                    return result
    return result
