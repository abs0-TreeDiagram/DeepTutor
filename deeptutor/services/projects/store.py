"""Scoped project directories. SQLite retains file metadata and revision history."""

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

from .documents import display_name, inspect_copy, relative_name
from .folders import Changes, checked_path


class Conflict(ValueError):
    pass


RUN_TIMEOUT = 300
RUN_EXPIRY_MS = (RUN_TIMEOUT + 60) * 1000


SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL, source TEXT NOT NULL,
 archived INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS session_projects (
 session_id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 token TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_plan_slots (
 plan TEXT PRIMARY KEY, session TEXT, project TEXT, due INTEGER, lease TEXT, started INTEGER
);
CREATE TABLE IF NOT EXISTS files (
 id TEXT PRIMARY KEY, project TEXT REFERENCES projects(id), name TEXT NOT NULL,
 kind TEXT NOT NULL, version INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
 updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS active_names
 ON files(coalesce(project,''), name COLLATE NOCASE) WHERE archived=0;
CREATE TABLE IF NOT EXISTS folders (
 project TEXT REFERENCES projects(id) NOT NULL, name TEXT COLLATE NOCASE NOT NULL,
 PRIMARY KEY(project,name)
);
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


def project_root(pid: str) -> Path:
    """Internal location only. Writes must go through a versioned transaction."""
    return checked_path(store_path().parent, pid)


class _Connection(sqlite3.Connection):
    changes: Changes


def _upgrade(db):
    """Publish pre-folder project files on the first write, retaining their ids."""
    if db.execute("PRAGMA user_version").fetchone()[0]:
        return
    db.execute("DROP INDEX IF EXISTS project_names")
    for row in db.execute("SELECT id FROM projects"):
        db.changes.mkdir(row["id"])
    for row in db.execute(
        """SELECT f.project,f.id,f.name,f.archived,c.data FROM files f JOIN copies c
           ON c.file_id=f.id AND c.version=f.version
           WHERE f.project IS NOT NULL"""
    ):
        name = row["name"]
        try:
            relative_name(name)
        except ValueError:
            # Older display-only names could be Windows devices or end with a dot.
            name = f"旧文件-{row['id']}"
            db.execute("UPDATE files SET name=? WHERE id=?", (name, row["id"]))
        if row["archived"]:
            continue
        # A previous migration may have stopped between a write and the SQL commit.
        path = checked_path(db.changes.base, row["project"], name)
        if (
            path.is_file()
            and path.stat().st_size == len(row["data"])
            and path.read_bytes() == row["data"]
        ):
            continue
        db.changes.write(row["project"], name, row["data"], replace=False)
    db.execute("PRAGMA user_version=1")


@contextmanager
def transaction(*, write=False):
    managed_scope(write=write)
    path = store_path()
    if write:
        path.parent.mkdir(exist_ok=True, parents=True)
    target = path if write or path.exists() else ":memory:"
    with closing(sqlite3.connect(target, timeout=8, factory=_Connection)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript(SCHEMA)
        if not write:
            with db:
                db.execute("BEGIN")
                yield db
            return
        db.changes = Changes(path.parent)
        db.execute("BEGIN IMMEDIATE")
        try:
            _upgrade(db)
            yield db
            db.commit()
        except BaseException as exc:
            db.changes.undo.close()
            db.rollback()
            if isinstance(exc, OSError):
                raise Conflict("无法保存项目文件，请检查文件是否被占用以及磁盘可用空间。") from exc
            raise
        finally:
            db.changes.close()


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
    db.changes.mkdir(pid)
    write_copy(db, pid, "追踪.md", f"# {name.strip()}\n\n".encode(), kind="tracking")
    return pid


def update_project(db, pid, name, goal, revision, archived):
    row = project(db, pid)
    if row["revision"] != revision:
        raise Conflict("项目已变更，请刷新后重试。")
    if archived is None and row["archived"]:
        raise Conflict("项目已归档。")
    if archived:
        db.execute("DELETE FROM session_projects WHERE project=?", (pid,))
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


def delete_project(db, pid: str, revision: int):
    row = project(db, pid)
    if revision != row["revision"]:
        raise Conflict("项目已变更，请刷新后重试。")
    if not row["archived"]:
        raise Conflict("请先归档项目，再确认永久删除。")
    db.changes.delete_project(pid)
    db.execute("DELETE FROM session_projects WHERE project=?", (pid,))
    db.execute("DELETE FROM session_plan_slots WHERE project=?", (pid,))
    db.execute("DELETE FROM runs WHERE project=?", (pid,))
    db.execute("DELETE FROM plan_drafts WHERE project=?", (pid,))
    db.execute("DELETE FROM copies WHERE file_id IN (SELECT id FROM files WHERE project=?)", (pid,))
    db.execute("DELETE FROM files WHERE project=?", (pid,))
    db.execute("DELETE FROM folders WHERE project=?", (pid,))
    db.execute("DELETE FROM projects WHERE id=?", (pid,))


def _ensure_folders(db, pid, parts):
    for depth in range(1, len(parts) + 1):
        name = "/".join(parts[:depth])
        row = db.execute(
            "SELECT name FROM folders WHERE project=? AND name=?", (pid, name)
        ).fetchone()
        if row and row["name"] != name:
            raise Conflict(f"文件夹名称大小写不一致，请使用「{row['name']}」。")
        if not row:
            db.execute("INSERT INTO folders VALUES(?,?)", (pid, name))
        db.changes.mkdir(pid, name)


def create_folder(db, pid: str, name: str):
    project(db, pid, writable=True)
    _ensure_folders(db, pid, relative_name(name).split("/"))
    db.execute("UPDATE projects SET updated=? WHERE id=?", (now_ms(), pid))


def remove_folder(db, pid: str, name: str):
    project(db, pid, writable=True)
    row = required(
        db, "SELECT name FROM folders WHERE project=? AND name=?", (pid, relative_name(name))
    )
    try:
        db.changes.remove(pid, row["name"], folder=True)
    except OSError as exc:
        raise Conflict("只能删除空文件夹，请先移出其中的内容。") from exc
    db.execute("DELETE FROM folders WHERE project=? AND name=?", (pid, row["name"]))
    db.execute("UPDATE projects SET updated=? WHERE id=?", (now_ms(), pid))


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
    if author == "assistant" and not pid:
        raise Conflict("导师不能直接修改公共资料。")
    if pid:
        project(db, pid, writable=True)
    if fid:
        info = check_file(db, fid, version)
        if info["project"] != pid or info["archived"]:
            raise Conflict("该文件已归档或不属于当前项目。")
        name = info["name"]
        kind = info["kind"]
    else:
        name = relative_name(name) if pid else display_name(name)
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
        _ensure_folders(db, pid, name.split("/")[:-1])
        db.changes.write(pid, name, data, replace=bool(version))
        db.execute("UPDATE projects SET updated=? WHERE id=?", (stamp, pid))
    return fid


def move_file(db, fid, version, name, *, author="user"):
    """Rename an active file, retaining its stable id and all prior versions."""
    info = check_file(db, fid, version)
    pid = info["project"]
    if not pid or info["archived"]:
        raise Conflict("只能移动当前项目中未归档的文件。")
    name = relative_name(name)
    if name == info["name"]:
        return fid
    _, copy = read_copy(db, fid)
    target = checked_path(store_path().parent, pid, name)
    if target.exists() and target != project_root(pid) / info["name"]:
        raise Conflict("目标位置已存在同名文件或文件夹。")
    try:
        db.execute("UPDATE files SET name=? WHERE id=?", (name, fid))
    except sqlite3.IntegrityError as exc:
        raise Conflict("该位置已有同名文件。") from exc
    db.changes.remove(pid, info["name"])
    return write_copy(db, pid, name, copy["data"], fid=fid, version=version, author=author)


def archive_file(db, fid, version, archived):
    info = check_file(db, fid, version)
    if bool(info["archived"]) == archived:
        return
    pid, name = info["project"], info["name"]
    stamp = now_ms()
    try:
        db.execute("UPDATE files SET archived=?, updated=? WHERE id=?", (archived, stamp, fid))
    except sqlite3.IntegrityError as exc:
        raise Conflict("原位置已有同名文件，请先移走该文件再恢复。") from exc
    if pid:
        if archived:
            db.changes.remove(pid, name)
        else:
            _, copy = read_copy(db, fid)
            _ensure_folders(db, pid, name.split("/")[:-1])
            db.changes.write(pid, name, copy["data"], replace=False)
        db.execute("UPDATE projects SET updated=? WHERE id=?", (stamp, pid))


def list_paths(db, pid: str):
    project(db, pid)
    rows = db.execute(FILE_SELECT + " WHERE f.project=? AND f.archived=0 ORDER BY f.name", (pid,))
    folders = db.execute("SELECT name FROM folders WHERE project=? ORDER BY name", (pid,))
    return {"files": [dict(r) for r in rows], "folders": [r["name"] for r in folders]}


def _by_name(db, pid, name):
    return db.execute(
        "SELECT id FROM files WHERE project=? AND name=? AND archived=0",
        (pid, relative_name(name)),
    ).fetchone()


def read_path(db, pid: str, name: str):
    project(db, pid)
    row = _by_name(db, pid, name)
    if not row:
        raise KeyError("项目文件不存在。")
    checked_path(store_path().parent, pid, name)
    return read_copy(db, row["id"])


def write_path(db, pid: str, name: str, data: bytes, *, version=0, author="assistant"):
    """Creating and updating are distinct. Existing files require their observed version."""
    project(db, pid, writable=True)
    row = _by_name(db, pid, name)
    if not row and version:
        raise Conflict("该路径的文件已移走或删除，请重新查看目录。")
    return write_copy(
        db, pid, name, data, fid=row["id"] if row else None, version=version, author=author
    )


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
        "folders": [dict(r) for r in db.execute("SELECT * FROM folders ORDER BY name")],
    }
