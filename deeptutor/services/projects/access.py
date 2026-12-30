"""Session selections and one-turn project grants, scoped to a managed workspace."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from deeptutor.multi_user.context import get_current_user
from deeptutor.services.workspace.context import current_workspace_id

from . import store


@dataclass(frozen=True, slots=True)
class Grant:
    owner: str
    workspace: str
    session: str
    project: str
    name: str
    instructions: str
    token: str = ""
    valid: Callable[[], bool] | None = None

    def check(self, db):
        if self.owner != get_current_user().id or self.workspace != current_workspace_id():
            raise store.Conflict("项目所属账号或工作区已改变。")
        if not self.project:
            return
        if self.token:
            if _binding(db, self.session) != (self.project, self.token):
                raise store.Conflict("对话已切换项目，原授权已撤销。")
        elif self.valid is None or not self.valid():
            raise store.Conflict("任务已停止或授权已改变。")
        return store.project(db, self.project, writable=True)


_scheduled: ContextVar[Grant | None] = ContextVar("scheduled_project", default=None)


def _binding(db, sid):
    row = db.execute(
        "SELECT b.project,b.token FROM session_projects b JOIN projects p ON b.project=p.id "
        "WHERE b.session_id=? AND p.archived=0",
        (sid,),
    ).fetchone()
    return tuple(row) if row else ("", "")


def selected_id(session_id: str) -> str:
    if not session_id or not store.store_path().is_file():
        return ""
    with store.transaction() as db:
        return _binding(db, session_id)[0]


def selection_id(db, sid: str) -> str:
    return _binding(db, sid)[0]


def select(db, sid: str, pid: str):
    if not sid:
        raise ValueError("请先创建对话。")
    if pid:
        store.project(db, pid, writable=True)
    if _binding(db, sid)[0] != pid:
        db.execute("DELETE FROM session_projects WHERE session_id=?", (sid,))
        if pid:
            db.execute("INSERT INTO session_projects VALUES(?,?,?)", (sid, pid, store.new_id()))
    return _binding(db, sid)


def admit(sid: str, expected: str | None = None, *, new: bool = False) -> str:
    """Freeze the selection at send time. Stale tabs cannot redirect a turn."""
    if not expected and not store.store_path().is_file():
        return ""
    with store.transaction(write=bool(new and expected)) as db:
        if new and expected:
            return select(db, sid, expected)[1]
        pid, token = _binding(db, sid)
        if expected is not None and expected != pid:
            raise store.Conflict("项目选择已改变，请重新确认当前项目后发送。")
        if token:
            store.managed_scope(write=True)
        elif db.execute(
            "SELECT 1 FROM files WHERE project IS NULL AND archived=0 LIMIT 1"
        ).fetchone():
            return "shared"
        return token


def _grant(sid, project, **kwargs):
    return Grant(
        get_current_user().id,
        current_workspace_id(),
        sid,
        project["id"],
        project["name"],
        project["goal"],
        **kwargs,
    )


def resolve(sid: str, token: str) -> Grant:
    if token == "shared":
        return Grant(get_current_user().id, current_workspace_id(), sid, "", "", "")
    with store.transaction() as db:
        pid, saved = _binding(db, sid)
        if not pid or not token or saved != token:
            raise store.Conflict("对话的项目授权已改变，请重新发送。")
        return _grant(sid, store.project(db, pid, writable=True), token=token)


@contextmanager
def scheduled_project(session_id: str, pid: str, *, valid: Callable[[], bool] = lambda: True):
    """Only the scheduling service may grant access independently of the composer."""
    grant = None
    if pid:
        store.managed_scope(write=True)
        with store.transaction() as db:
            grant = _grant(session_id, store.project(db, pid, writable=True), valid=valid)
    elif store.store_path().is_file():
        with store.transaction() as db:
            if db.execute(
                "SELECT 1 FROM files WHERE project IS NULL AND archived=0 LIMIT 1"
            ).fetchone():
                grant = resolve(session_id, "shared")
    token = _scheduled.set(grant)
    try:
        yield
    finally:
        _scheduled.reset(token)


def scheduled_grant(session_id: str) -> Grant | None:
    grant = _scheduled.get()
    return grant if grant and grant.session == session_id else None
