"""Account defaults and explicit per-conversation exec settings, outside chat history."""

from __future__ import annotations

from contextlib import closing
import sqlite3
from typing import Literal

from deeptutor.multi_user.paths import get_owner_path_service
from deeptutor.services.workspace.context import current_workspace_id

Policy = Literal["deny", "auto", "full"]
Choice = Literal["inherit", "deny", "auto", "full"]


def _path():
    return get_owner_path_service().get_settings_file("execution_policy.sqlite")


def choices(sid: str = "") -> tuple[str, str]:
    """Return (account policy, override). No database is created on an ordinary turn."""
    path = _path()
    if not path.exists():
        return "auto", "inherit"
    with closing(sqlite3.connect(path)) as db:
        rows = dict(
            db.execute(
                "SELECT session,policy FROM policies WHERE (workspace='' AND session='') "
                "OR (workspace=? AND session=?)",
                (current_workspace_id(), sid),
            )
        )
    return rows.get("", "auto"), rows.get(sid, "inherit") if sid else "inherit"


def save(policy: Choice, sid: str = "") -> None:
    if policy not in ("auto", "full", "deny") and not (sid and policy == "inherit"):
        raise ValueError("无效的代码执行权限。")
    path = _path()
    path.parent.mkdir(exist_ok=True, parents=True)
    key = (current_workspace_id() if sid else "", sid)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS policies(workspace TEXT, session TEXT, "
            "policy TEXT NOT NULL CHECK(policy IN ('deny','auto','full')), "
            "PRIMARY KEY(workspace,session))"
        )
        if policy == "inherit":
            db.execute("DELETE FROM policies WHERE workspace=? AND session=?", key)
        else:
            db.execute("INSERT OR REPLACE INTO policies VALUES(?,?,?)", (*key, policy))


def effective(sid: str, scheduled: str | None = None) -> str:
    # A scheduled job has a separate explicit grant. Never inherit a temporary chat override.
    if scheduled is not None:
        return scheduled if scheduled in ("auto", "full") else "deny"
    default, choice = choices(sid)
    return default if choice == "inherit" else choice
