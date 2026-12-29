"""A managed workspace contains one vault. Files live under stable project ids."""

from __future__ import annotations

from contextlib import closing, contextmanager
import json
from pathlib import Path
import sqlite3
import time
import uuid

from deeptutor.services.path_service import get_path_service
from deeptutor.services.workspace import get_content_workspace_service
from deeptutor.services.workspace.context import current_workspace_id, resolve_workspace_scope

from .documents import display_name, inspect_copy


class Conflict(ValueError):
    pass


RUN_TIMEOUT = 300
RUN_EXPIRY_MS = (RUN_TIMEOUT + 60) * 1000


SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL, source TEXT NOT NULL,
 archived INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS files (
 id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), name TEXT NOT NULL,
 kind TEXT NOT NULL, version INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
 updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS project_names ON files(coalesce(project,''), name COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS copies (
 file_id TEXT REFERENCES files(id), version INTEGER NOT NULL, created INTEGER NOT NULL,
 data BLOB NOT NULL, body TEXT NOT NULL, editable INTEGER NOT NULL, author TEXT NOT NULL,
 PRIMARY KEY(file_id,version)
);
CREATE TABLE IF NOT EXISTS runs (
 id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), plan TEXT,
 name TEXT NOT NULL, instruction TEXT NOT NULL, due INTEGER, started INTEGER NOT NULL,
 finished INTEGER, versions TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
 questions TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL DEFAULT '', draft_version INTEGER,
 proposal TEXT NOT NULL DEFAULT '',
 UNIQUE(plan,due)
);
CREATE INDEX IF NOT EXISTS project_runs ON runs(project, started DESC);
CREATE TABLE IF NOT EXISTS plan_drafts (
 id TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER NOT NULL, project TEXT
);
"""
FILE_SELECT = """
 SELECT f.*,length(c.data) size,c.editable,length(c.body)>0 readable,c.author
 FROM files f JOIN copies c ON f.id=c.file_id AND f.version=c.version
"""


def now_ms() -> int:
    return int(time.time() * 1000)


def new_id() -> str:
    return uuid.uuid4().hex


def managed_scope(*, write=False):
    scope = resolve_workspace_scope(current_workspace_id())
    if scope.workspace_id:
        service = get_content_workspace_service()
        if not any(
            r["workspace_id"] == scope.workspace_id and r.get("follows_root")
            for r in service._catalog()
        ):
            raise ValueError("仅支持 DT 管理的工作区，请切换至通用工作区或新建一个工作区。")
    if write and scope.archived:
        raise Conflict("工作区已归档，请先恢复。")
    return scope


def store_path() -> Path:
    root = get_path_service().workspace_root
    path = root / "projects" / "projects.sqlite3"
    if path.resolve() != root.resolve() / "projects" / "projects.sqlite3":
        raise ValueError("项目存储位置不能重定向。")
    return path


@contextmanager
def transaction(*, write=False):
    managed_scope(write=write)
    path = store_path()
    if write:
        path.parent.mkdir(exist_ok=True, parents=True)
    with closing(sqlite3.connect(path if write or path.exists() else ":memory:", timeout=8)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript(SCHEMA)
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db


def required(db, query, params):
    row = db.execute(query, params).fetchone()
    if not row:
        raise KeyError("记录不存在。")
    return dict(row)


def project(db, pid: str, *, writable=False):
    row = required(db, "SELECT * FROM projects WHERE id=?", (pid,))
    if writable and row["archived"]:
        raise Conflict("项目已归档，请先恢复。")
    return row


def create_project(db, name: str, goal: str, source: str = ""):
    if not name.strip():
        raise ValueError("请输入项目名称。")
    pid = new_id()
    db.execute(
        "INSERT INTO projects(id,name,goal,source,updated) VALUES(?,?,?,?,?)",
        (pid, name.strip(), goal.strip(), source, now_ms()),
    )
    write_copy(db, pid, "追踪.md", f"# {name.strip()}\n\n".encode(), kind="tracking")
    return pid


def update_project(db, pid, name, goal, revision, archived):
    row = project(db, pid)
    if row["revision"] != revision:
        raise Conflict("项目已变更，请刷新后重试。")
    if archived is None and row["archived"]:
        raise Conflict("项目已归档。")
    name = name.strip() if name is not None else row["name"]
    if not name:
        raise ValueError("请输入项目名称。")
    db.execute(
        "UPDATE projects SET name=?,goal=?,archived=?,updated=?,revision=revision+1 WHERE id=?",
        (
            name,
            goal.strip() if goal is not None else row["goal"],
            archived if archived is not None else row["archived"],
            now_ms(),
            pid,
        ),
    )


def file_info(db, fid):
    return required(db, FILE_SELECT + " WHERE f.id=?", (fid,))


def read_copy(db, fid, version=None):
    info = file_info(db, fid)
    copy = required(
        db,
        "SELECT * FROM copies WHERE file_id=? AND version=?",
        (fid, info["version"] if version is None else version),
    )
    return info, copy


def check_file(db, fid, version):
    info = file_info(db, fid)
    if info["project"]:
        project(db, info["project"], writable=True)
    if info["version"] != version:
        raise Conflict("文件已有新版本。当前草稿保留在编辑框中，请另存或复制后再加载新版。")
    return info


def write_copy(
    db, pid, name, data, *, kind="file", fid=None, version=None, author="user", require_text=False
):
    if pid:
        project(db, pid, writable=True)
    if fid:
        info = check_file(db, fid, version)
        if info["project"] != pid or info["archived"]:
            raise Conflict("该文件已归档或不属于当前项目。")
        name = info["name"]
        kind = info["kind"]
        if author == "assistant" and kind not in {"draft", "tracking"}:
            raise Conflict("导师只能写入项目追踪文档及生成的草稿。")
    else:
        name = display_name(name)
        fid, version = new_id(), 0

    body, editable = inspect_copy(name, data)
    if (require_text or kind in {"draft", "tracking"}) and not editable:
        raise ValueError("请使用 UTF-8 文本格式，直接编辑的内容最多 100 万字。")
    stamp = now_ms()
    if version:
        db.execute("UPDATE files SET version=version+1, updated=? WHERE id=?", (stamp, fid))
    else:
        try:
            db.execute(
                "INSERT INTO files(id,project,name,kind,version,updated) VALUES(?,?,?,?,1,?)",
                (fid, pid, name, kind, stamp),
            )
        except sqlite3.IntegrityError as exc:
            raise Conflict("已存在同名文件。请打开该文件并上传新版，或换用其他名称。") from exc
    db.execute(
        "INSERT INTO copies VALUES(?,?,?,?,?,?,?)",
        (fid, version + 1, stamp, data, body, editable, author),
    )
    if pid:
        db.execute("UPDATE projects SET updated=? WHERE id=?", (stamp, pid))
    return fid


def archive_file(db, fid, version, archived):
    info = check_file(db, fid, version)
    if info["kind"] == "tracking":
        raise Conflict("追踪文档随项目一起归档。")
    db.execute("UPDATE files SET archived=?, updated=? WHERE id=?", (archived, now_ms(), fid))


def authorized_files(db, pid, ids):
    result = []
    for fid in dict.fromkeys(ids):
        info = file_info(db, fid)
        if info["project"] not in {None, pid} or info["archived"] or info["kind"] == "tracking":
            raise ValueError("计划材料须为当前项目或工作区中未归档的文件。")
        if not info["readable"]:
            raise ValueError(f"无法读取《{info['name']}》的文字，请改用可提取文字的版本。")
        result.append(info)
    return result


def list_runs(db, pid, before=None):
    project(db, pid)
    rows = db.execute(
        """SELECT id,project,plan,name,instruction,due,started,finished,versions,status,summary,
                  questions,draft,draft_version,length(proposal)>0 has_proposal
           FROM runs WHERE project=? AND started<? ORDER BY started DESC LIMIT 30""",
        (pid, before or 2**63 - 1),
    )
    result = [{**dict(r), "versions": json.loads(r["versions"])} for r in rows]
    for row in result:
        if row["status"] == "running" and row["started"] < now_ms() - RUN_EXPIRY_MS:
            row.update(status="error", summary="执行已中断，可重新发起任务。")
    return result


def overview(db):
    return {
        "projects": [dict(r) for r in db.execute("SELECT * FROM projects ORDER BY updated DESC")],
        "files": [dict(r) for r in db.execute(FILE_SELECT + " ORDER BY f.updated DESC")],
    }
