"""Bounded learning history scan. Only durable, visible exchanges are eligible."""

from __future__ import annotations

import hashlib
import json

from deeptutor.services.memory import learning_turns
from deeptutor.services.memory.snapshot.adapters import _iter_chat_dbs
from deeptutor.services.session.study_records import read_db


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
        if not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE name='mastery_topic_meta'"
        ).fetchone():
            return {}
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
        sessions = learning_turns.sessions(conn)
        for sid, (title, prefs, _) in sessions.items():
            if (
                wanted
                and options.get("sessions") is not None
                and prefix + sid not in options["sessions"]
            ):
                continue
            if (prefs.get("session_kind") or "") not in (
                "",
                "selection_tutor",
            ):
                continue
            own = prefs
            side = prefs.get("session_kind") == "selection_tutor"
            if side:
                parent = sessions.get(prefs.get("parent_session_id"))
                if not parent or parent[1].get("session_kind") or parent[1].get("archived"):
                    continue
                title, prefs, _ = parent
            cap = prefs.get("capability") or "chat"
            if cap not in ("chat", "mastery_path", "deep_solve", "ask_questions"):
                continue
            path = prefs.get("mastery_path_id")
            if (path or cap == "mastery_path") and path not in courses:
                continue
            kind = {"branch": "已合并话题", "main": "持久对话"}.get(
                prefs.get("lifelong_kind"), "精通之路" if path else "普通对话"
            )
            if side:
                kind = "侧边对话"
            source = f"{kind} · {title or courses.get(path) or '未命名'}"
            attempts = None
            requested = options.get("messages") if wanted else None
            for user, reply in learning_turns.pairs(conn, sid, own, requested):
                at = user["created_at"]
                if not _in_range(at, options):
                    continue
                mid = user["id"]
                if requested is not None and str(mid) not in requested:
                    continue
                # A regenerated tutor reply changes the source, not the learner's study turn.
                identity = _key(prefix, sid, mid, at)
                origin = identity + "." + str(reply["id"])
                if identity in seen or (wanted is not None and origin not in wanted):
                    continue
                record = learning_turns.exchange(conn, sid, user, reply)
                if not record:
                    continue
                question, answer, marks, request, turn = record
                course = request.get("masteryPathId")
                if course and course not in courses:
                    continue
                size = 16000 if wanted else 1600
                evidence = ""
                if path or course:
                    if attempts is None:
                        attempts = _attempts(conn, sid)
                    evidence = " ".join(
                        [str(request.get("masteryPoints") or ""), *attempts.get(turn, [])]
                    ).strip()
                if marks:
                    evidence = f"{evidence}\n本人阅读标记 {marks}".strip()
                if not (question.strip() or evidence) or not (answer.strip() or evidence):
                    continue
                if not _matches(options, source, question, answer, evidence):
                    continue
                yield (
                    dict(
                        origin=origin,
                        signature=_key(question, answer, evidence),
                        at=at,
                        source=source,
                        session_id=prefix + sid,
                        message_id=str(mid),
                        reply_id=str(reply["id"]),
                    ),
                    question[:size],
                    answer[:size],
                    evidence[:size],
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
            if (
                wanted
                and options.get("sessions") is not None
                and f"{prefix}project:{path}:{kp}" not in options["sessions"]
            ):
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
                        signature=_key(user["content"], tutor["content"], user.get("action")),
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
    options = options or {}
    for prefix, chat in _iter_chat_dbs():
        db = chat.parent / "workspace" / "learning" / "mastery" / "mastery.sqlite3"
        courses = _courses(db)
        for provider, path in ((_chats, chat), (_projects, db)):
            if wanted and provider is _projects and options.get("sessions") is not None:
                if not any(sid.startswith(prefix + "project:") for sid in options["sessions"]):
                    continue
            for row in provider(path, prefix, courses, options, excluded, wanted):
                if wanted and options.get("verify_only"):
                    # Large manual checks should never retain the source bodies.
                    row = (row[0], "", "", "")
                result[row[0]["origin"]] = row
                if (wanted is not None and len(result) == len(wanted)) or len(result) >= limit:
                    return result
    return result


def verified(sources, *, with_text=False):
    """Validate the precise selected reply and the evidence that informed each activity."""
    by_origin = {
        item["origin"]: item
        for item in sources
        if item.get("session_id") and item.get("message_id")
    }
    if not by_origin:
        return {}
    scope = {
        "verify_only": not with_text,
        "sessions": {item["session_id"] for item in by_origin.values()},
        "messages": {item["message_id"] for item in by_origin.values()},
    }
    current = scan(scope, wanted=by_origin, limit=len(by_origin))
    return {
        key: row
        for key, row in current.items()
        if not by_origin[key].get("signature") or by_origin[key]["signature"] == row[0]["signature"]
    }
