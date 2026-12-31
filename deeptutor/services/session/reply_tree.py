"""One durable chat turn per question, anchored to one version of a main reply."""

from __future__ import annotations

import json
from typing import Any

from deeptutor.core.turn_status import ACTIVE_TURN_STATUSES

from .quote_attachments import read_quotes, with_quotes
from .read_ranges import read_excerpts
from .sqlite_store import SQLiteSessionStore

KIND = "reply_tree"


def is_tree(context: Any) -> bool:
    return isinstance(context, dict) and context.get("scope") == KIND


def _sqlite(store):
    if not isinstance(store, SQLiteSessionStore):
        raise RuntimeError("Tree follow-ups require local SQLite conversation storage.")
    return store


def _root(conn, root_id, *, writing=False):
    from deeptutor.services.workspace.context import get_workspace_scope

    row = conn.execute(
        "SELECT preferences_json FROM sessions WHERE id=? AND deleted_at IS NULL", (root_id,)
    ).fetchone()
    if not row:
        raise LookupError("Conversation not found.")
    prefs = json.loads(row[0] or "{}")
    scope = get_workspace_scope()
    if scope and str(prefs.get("workspace_id") or "") != scope.workspace_id:
        raise LookupError("Conversation not found in this workspace.")
    if prefs.get("session_kind") in (KIND, "selection_tutor"):
        raise LookupError("Select a main conversation.")
    if writing and (prefs.get("archived") or (scope and scope.archived)):
        raise RuntimeError("Restore the conversation before editing follow-ups.")
    return prefs


def _origin(conn, ctx):
    root_id, mid = ctx["parent_session_id"], ctx["quoted_message_id"]
    prefs = _root(conn, root_id, writing=True)
    if not conn.execute(
        "SELECT 1 FROM messages WHERE session_id=? AND id=? AND role='assistant'",
        (root_id, mid),
    ).fetchone():
        raise LookupError("The original reply is no longer available.")
    if ctx["tree_parent_id"]:
        _parent(conn, ctx, ctx["tree_parent_id"])
    return prefs


def _parent(conn, ctx, sid):
    row = conn.execute(
        """SELECT n.parent_id,n.question,t.status,t.assistant_message_id
           FROM reply_tree_nodes n
           JOIN sessions s ON s.id=n.session_id AND s.deleted_at IS NULL
           JOIN turns t ON t.session_id=n.session_id
           WHERE n.session_id=? AND n.root_id=? AND n.message_id=?
           ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1""",
        (sid, ctx["parent_session_id"], ctx["quoted_message_id"]),
    ).fetchone()
    if not row or row["status"] != "completed" or not row["assistant_message_id"]:
        raise LookupError("Only a completed reply in this tree can be followed up.")
    return row


async def prepare(store, payload):
    """Validate before creating the node. Resolve preferences afresh for each child."""
    raw = payload["selection_tutor_context"]
    root_id = str(raw.get("parent_session_id") or "").strip()
    mid = str(raw.get("quoted_message_id") or "")
    if not (root_id and mid.isascii() and mid.isdecimal() and 0 < len(mid) <= 19):
        raise RuntimeError("A follow-up needs a main reply.")
    if not 0 < int(mid) < 2**63:
        raise RuntimeError("Invalid main reply.")
    if not str(payload.get("content") or "").strip():
        raise RuntimeError("Enter a follow-up question.")
    if (
        payload.get("regenerate")
        or payload.get("parent_message_id") is not None
        or not payload.get("persist_user_message", True)
        or payload.get("preserve_session_preferences")
    ):
        raise RuntimeError("Each follow-up starts a new question.")
    ctx = {
        "scope": KIND,
        "parent_session_id": root_id,
        "quoted_message_id": int(mid),
        "tree_parent_id": str(raw.get("tree_parent_id") or "").strip() or None,
        "source_message_role": "assistant",
    }

    def check():
        with store._connect() as conn:
            return _origin(conn, ctx)

    try:
        prefs = await _sqlite(store)._run(check)
    except LookupError as exc:
        raise RuntimeError(str(exc)) from exc
    if not payload.get("llm_selection") and prefs.get("llm_selection"):
        payload["llm_selection"] = prefs["llm_selection"]
    if prefs.get("persona"):
        payload.setdefault("persona", prefs["persona"])
    if prefs.get("reply_language_override"):
        payload.setdefault("reply_language_override", prefs["reply_language_override"])
    if not payload.get("language") and prefs.get("language"):
        payload["language"] = prefs["language"]
    # A question is always a private plain chat. It cannot switch the teaching
    # state, start a quiz, edit the workspace or wait for a tool-card reply.
    payload.update(
        selection_tutor_context=ctx,
        auto_route=False,
        capability="chat",
        tools=[],
        skills=[],
        mcp=[],
        knowledge_bases=[],
        answer_by="",
    )
    if any(
        payload.get(k)
        for k in (
            "workspace_mode",
            "mastery_path_id",
            "followup_question_context",
            "consult_partner_id",
            "partner_discussion_group_id",
            "create_target",
            "note_generation",
            "note_document_id",
            "memory_references",
        )
    ):
        raise RuntimeError("A follow-up must use the plain chat mode.")
    return ctx


async def attach(store, sid, ctx, payload, preferences):
    """Bind only a fresh session; never repurpose an existing chat as a deletable node."""

    def write():
        with store._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            _origin(conn, ctx)
            row = conn.execute(
                "SELECT preferences_json FROM sessions WHERE id=? AND deleted_at IS NULL", (sid,)
            ).fetchone()
            if not row or sid == ctx["parent_session_id"]:
                raise RuntimeError("Invalid follow-up session.")
            existing = json.loads(row[0] or "{}")
            submission = payload.get("client_submission_id")
            if submission:
                if not conn.execute(
                    "SELECT 1 FROM turn_submissions WHERE session_id=? AND client_submission_id=?",
                    (sid, submission),
                ).fetchone():
                    raise RuntimeError("Follow-up submission not reserved.")
                # The application service has already verified the request
                # digest. A retry must keep the original edge.
                if (
                    existing.get("session_kind") == KIND
                    and conn.execute(
                        """SELECT 1 FROM reply_tree_nodes WHERE session_id=? AND root_id=?
                       AND message_id=? AND parent_id IS ? AND question=?""",
                        (
                            sid,
                            ctx["parent_session_id"],
                            ctx["quoted_message_id"],
                            ctx["tree_parent_id"],
                            payload["content"],
                        ),
                    ).fetchone()
                ):
                    return
            if (
                set(existing) - {"workspace_id"}
                or conn.execute("SELECT 1 FROM turns WHERE session_id=?", (sid,)).fetchone()
                or conn.execute("SELECT 1 FROM messages WHERE session_id=?", (sid,)).fetchone()
            ):
                raise RuntimeError("Each follow-up needs its own new conversation.")
            conn.execute(
                """INSERT INTO reply_tree_nodes(session_id,root_id,message_id,parent_id,question)
                   VALUES(?,?,?,?,?)""",
                (
                    sid,
                    ctx["parent_session_id"],
                    ctx["quoted_message_id"],
                    ctx["tree_parent_id"],
                    payload["content"],
                ),
            )
            conn.execute(
                "UPDATE sessions SET preferences_json=? WHERE id=?",
                (
                    json.dumps(
                        {**existing, **preferences, "session_kind": KIND}, ensure_ascii=False
                    ),
                    sid,
                ),
            )

    try:
        await _sqlite(store)._run(write)
    except LookupError as exc:
        raise RuntimeError(str(exc)) from exc


_NODES = """
    SELECT n.session_id AS id, n.parent_id, CAST(n.message_id AS TEXT) AS message_id,
           n.question, s.created_at, t.status, t.id AS turn_id
    FROM reply_tree_nodes n JOIN sessions s ON s.id=n.session_id
    JOIN turns t ON t.id=(SELECT id FROM turns WHERE session_id=n.session_id
                          ORDER BY created_at DESC,rowid DESC LIMIT 1)
    WHERE n.root_id=? AND s.deleted_at IS NULL
    ORDER BY s.created_at, s.rowid
"""


async def nodes(store, root_id):
    def read():
        with store._connect() as conn:
            _root(conn, root_id)
            return [dict(row) for row in conn.execute(_NODES, (root_id,))]

    return await _sqlite(store)._run(read)


async def delete(store, root_id, node_id):
    """Check the entire subtree for active turns and delete all or nothing."""

    def write():
        with store._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            _root(conn, root_id, writing=True)
            rows = conn.execute(
                """WITH RECURSIVE subtree(id) AS (
                     SELECT session_id FROM reply_tree_nodes WHERE root_id=? AND session_id=?
                     UNION
                     SELECT n.session_id FROM reply_tree_nodes n JOIN subtree s ON n.parent_id=s.id
                     WHERE n.root_id=?
                   )
                   SELECT s.id, t.status FROM subtree s LEFT JOIN turns t ON t.session_id=s.id""",
                (root_id, node_id, root_id),
            ).fetchall()
            if not rows:
                raise LookupError("Follow-up not found.")
            if any(not r["status"] or r["status"] in ACTIVE_TURN_STATUSES for r in rows):
                raise RuntimeError("Wait for the follow-up to finish or stop it before deleting.")
            ids = list(dict.fromkeys(row["id"] for row in rows))
            conn.executemany("DELETE FROM sessions WHERE id=?", ((sid,) for sid in ids))
            return ids

    return await _sqlite(store)._run(write)


def _excerpt(text, limit):
    if len(text) <= limit:
        return text
    if limit < 7:
        return text[: max(0, limit)]
    half = (limit - 5) // 2
    return text[:half] + " […] " + text[-half:]


def _message(conn, sid, mid):
    row = conn.execute(
        """SELECT id,role,content,parent_message_id,attachments_json,
                  CASE WHEN json_valid(metadata_json)
                       THEN json_extract(metadata_json,'$.read_ranges') END AS ranges
           FROM messages WHERE session_id=? AND id=?""",
        (sid, mid),
    ).fetchone()
    if row is None:
        raise LookupError("The referenced message was removed.")
    text = row["content"]
    if row["role"] == "user":
        text = with_quotes(text, read_quotes(json.loads(row["attachments_json"] or "[]")))
    return {
        "role": row["role"],
        "content": text,
        "metadata": {"read_ranges": json.loads(row["ranges"] or "[]")},
    }, row["parent_message_id"]


def _history(conn, ctx):
    """Walk upward only. Neither later main turns nor siblings are eligible."""
    _root(conn, ctx["parent_session_id"])
    sid = ctx["tree_parent_id"]
    mid = ctx["quoted_message_id"]
    messages = []
    seen = set()
    # Keep both ends of a long derivation. Only distant rounds are shortened
    # aggressively. Budgeting bounds reads without imposing a tree depth.
    left = 32000
    while sid:
        if sid in seen:
            raise RuntimeError("Invalid follow-up path.")
        seen.add(sid)
        parent = _parent(conn, ctx, sid)
        answer, question_id = _message(conn, sid, parent["assistant_message_id"])
        question, _ = _message(conn, sid, question_id)
        cap = 16000 if not messages else (4800 if left >= 8000 else 700)
        answer["content"] = _excerpt(answer["content"], min(left, cap))
        left -= len(answer["content"])
        question["content"] = _excerpt(question["content"], min(left, 4000 if cap > 700 else 300))
        left -= len(question["content"])
        messages.extend([answer, question])
        sid = parent["parent_id"]
        if left < 1500 and sid:
            messages.append({"role": "omitted"})
            break
    # Keep the original reply and its question even after a deep descent.
    left = 18000 if messages else 32000
    root_id = ctx["parent_session_id"]
    for index in range(18):
        if not mid or left < 500:
            break
        message, mid = _message(conn, root_id, mid)
        if index == 0 and message["role"] != "assistant":
            raise LookupError("The referenced reply is unavailable.")
        if message["role"] in {"assistant", "user"}:
            cap = (10000 if messages else 20000) if index == 0 else 4000
            message["content"] = _excerpt(message["content"], min(left, cap))
            left -= len(message["content"])
            messages.append(message)
    if mid:
        messages.append({"role": "omitted"})
    messages.reverse()
    return {**ctx, "conversation_messages": messages, "read_excerpts": read_excerpts(messages)}


async def context(store, ctx):
    def read():
        with store._connect() as conn:
            conn.execute("BEGIN")
            return _history(conn, ctx)

    try:
        return await _sqlite(store)._run(read)
    except LookupError as exc:
        raise ValueError(str(exc)) from exc
