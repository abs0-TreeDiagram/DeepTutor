"""Isolated project file operations. No writes to user data or external calls."""

from __future__ import annotations

import os
import sqlite3

import pytest

from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import get_account_path_service, user_context
from deeptutor.services.projects import store
from deeptutor.services.projects.documents import relative_name
from deeptutor.services.workspace import ContentWorkspaceService
from deeptutor.services.workspace.context import workspace_context


@pytest.fixture
def account(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    user = CurrentUser(
        "unit-files", "tester", "admin", UserScope("admin", "unit-files", tmp_path / "account")
    )
    with user_context(user):
        get_account_path_service().ensure_all_directories()
        yield ContentWorkspaceService()


@pytest.fixture
def pid(account):
    with store.transaction(write=True) as db:
        return store.create_project(db, "英语", "学习计划")


@pytest.mark.parametrize(
    "name",
    [
        "",
        "a/../b",
        "./a",
        "x//y",
        "/x",
        "C:/Users/test",
        "a\\b",
        "CON.pdf",
        "aux",
        "test:stream",
        "dir/ABC./x",
        "OK/.DEEPTUTOR/hidden",
        "x/ file.txt",
        "a/.. /x",
        "a" * 151,
    ],
)
def test_reject_unsafe_paths(name):
    with pytest.raises(ValueError):
        relative_name(name)


def test_files_and_history_follow_stable_id(pid):
    root = store.project_root(pid)
    with store.transaction(write=True) as db:
        fid = store.write_path(db, pid, "备考/词汇/语境.md", b"old")
        store.create_folder(db, pid, "备用")
        image = store.write_path(db, pid, "图像/配图.png", b"\x89PNG\x00")
    assert (root / "备考/词汇/语境.md").read_bytes() == b"old"
    assert (root / "图像/配图.png").read_bytes() == b"\x89PNG\x00"
    with store.transaction(write=True) as db:
        assert store.read_path(db, pid, "图像/配图.png")[0]["id"] == image
        assert set(store.list_paths(db, pid)["folders"]) == {"备考", "备考/词汇", "备用", "图像"}
        assert store.write_path(db, pid, "备考/词汇/语境.md", b"new", version=1) == fid
        store.move_file(db, fid, 2, "阅读/语境.md")
        store.remove_folder(db, pid, "备考/词汇")
    assert not (root / "备考/词汇").exists()
    assert (root / "阅读/语境.md").read_bytes() == b"new"
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.write_path(db, pid, "阅读/语境.md", b"stale", version=2)
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.write_path(db, pid, "阅读/语境.md", b"blind")
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.remove_folder(db, pid, "阅读")
    with store.transaction() as db:
        info, copy = store.read_path(db, pid, "阅读/语境.md")
        assert (info["id"], copy["version"]) == (fid, 3)
        assert store.read_copy(db, fid, 1)[1]["data"] == b"old"
        assert {r["name"] for r in store.overview(db)["folders"]} == {
            "备考",
            "备用",
            "阅读",
            "图像",
        }


def test_recycle_and_restore_conflicting_file(pid):
    root = store.project_root(pid)
    with store.transaction(write=True) as db:
        fid = store.write_path(db, pid, "笔记/test.md", b"one")
        store.archive_file(db, fid, 1, True)
        store.remove_folder(db, pid, "笔记")
    assert not (root / "笔记").exists()
    with store.transaction(write=True) as db:
        with pytest.raises(KeyError):
            store.read_path(db, pid, "笔记/test.md")
        other = store.write_path(db, pid, "笔记/test.md", b"two")
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.archive_file(db, fid, 1, False)
    assert (root / "笔记/test.md").read_bytes() == b"two"
    with store.transaction(write=True) as db:
        store.move_file(db, other, 1, "笔记/2.md")
        store.archive_file(db, fid, 1, False)
    assert (root / "笔记/test.md").read_bytes() == b"one"
    assert (root / "笔记/2.md").read_bytes() == b"two"


def test_rollback_folder_edits_and_project_deletion(pid):
    root = store.project_root(pid)
    tracking = (root / "追踪.md").read_bytes()
    with pytest.raises(RuntimeError), store.transaction(write=True) as db:
        store.write_path(db, pid, "追踪.md", b"changed", version=1)
        store.write_path(db, pid, "a/b/c.md", b"new")
        store.update_project(db, pid, None, None, 1, True)
        store.delete_project(db, pid, 2)
        raise RuntimeError("interrupted")
    assert (root / "追踪.md").read_bytes() == tracking
    assert not (root / "a").exists()
    with store.transaction() as db:
        assert store.read_path(db, pid, "追踪.md")[1]["data"] == tracking
        assert not store.list_paths(db, pid)["folders"]
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.delete_project(db, pid, 2)
    with pytest.raises(store.Conflict, match="归档"), store.transaction(write=True) as db:
        store.delete_project(db, pid, 1)
    assert root.is_dir()


def test_archive_delete_scoped_to_project(pid):
    root = store.project_root(pid)
    with store.transaction(write=True) as db:
        second = store.create_project(db, "阅读", "")
        shared = store.write_copy(db, None, "资料.md", b"shared")
        fid = store.write_path(db, pid, "目录/x.txt", b"1")
        db.execute("INSERT INTO session_projects VALUES('s', ?, 'abc')", (pid,))
        db.execute("INSERT INTO session_plan_slots(plan,project) VALUES('act',?)", (pid,))
        store.update_project(db, pid, None, None, 1, True)
        assert not db.execute("SELECT * FROM session_projects").fetchall()
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.write_path(db, pid, "目录/x.txt", b"2", version=1)
    assert (root / "目录/x.txt").read_bytes() == b"1"
    with store.transaction(write=True) as db:
        store.delete_project(db, pid, 2)
    assert not root.exists()
    assert store.project_root(second).is_dir()
    with store.transaction() as db:
        assert not db.execute("SELECT 1 FROM copies WHERE file_id=?", (fid,)).fetchone()
        assert not db.execute("SELECT 1 FROM session_plan_slots").fetchone()
        assert store.read_copy(db, shared)[1]["data"] == b"shared"
        assert [p["id"] for p in store.overview(db)["projects"]] == [second]
        assert not store.overview(db)["folders"]


def test_workspace_boundary(account, pid):
    other = account.create_workspace("托管课程")["workspace_id"]
    with workspace_context(other), store.transaction(write=True) as db:
        with pytest.raises(KeyError):
            store.read_path(db, pid, "追踪.md")
        local = store.create_project(db, "本地", "")
        assert ".deeptutor" in store.project_root(local).parts
        with pytest.raises(store.Conflict):
            store.write_copy(db, None, "共享.txt", b"shared", author="assistant")
    with store.transaction() as db:
        assert not store.project_root(local).exists()


def test_hardlink_rejected(pid, tmp_path):
    root = store.project_root(pid)
    out = tmp_path / "private.txt"
    out.write_bytes(b"private")
    os.link(out, root / "alias.txt")
    with pytest.raises(ValueError, match="链接"), store.transaction(write=True) as db:
        store.write_path(db, pid, "alias.txt", b"new")
    assert out.read_bytes() == b"private"
    with store.transaction() as db:
        with pytest.raises(KeyError):
            store.read_path(db, pid, "alias.txt")


def test_move_rejects_collision_without_losing_previous_content(pid):
    with store.transaction(write=True) as db:
        first = store.write_path(db, pid, "a/b.md", b"first")
        second = store.write_path(db, pid, "a/c.md", b"second")
    with pytest.raises(store.Conflict), store.transaction(write=True) as db:
        store.move_file(db, first, 1, "a/c.md")
    with store.transaction() as db:
        assert store.read_path(db, pid, "a/b.md")[0]["id"] == first
        assert store.read_path(db, pid, "a/c.md")[0]["id"] == second
    root = store.project_root(pid)
    assert (root / "a/b.md").read_bytes() == b"first"
    assert (root / "a/c.md").read_bytes() == b"second"


@pytest.mark.parametrize("interrupted", [False, True])
def test_upgrade_legacy_store(account, interrupted):
    path = store.store_path()
    path.parent.mkdir(exist_ok=True, parents=True)
    pid = store.new_id()
    with sqlite3.connect(path) as db:
        db.executescript(store.SCHEMA)
        db.execute("INSERT INTO projects VALUES(?, 'old', '', '', 0, 1, 1)", (pid,))
        db.execute("INSERT INTO files VALUES('f', ?, 'old.md', 'file', 2, 0, 1)", (pid,))
        for v in (1, 2):
            db.execute("INSERT INTO copies VALUES('f', ?, 1, ?, '', 0, 'user')", (v, bytes([v])))
    db.close()
    if interrupted:
        store.project_root(pid).mkdir(parents=True)
        (store.project_root(pid) / "old.md").write_bytes(b"\x02")
    with store.transaction(write=True) as db:
        assert store.read_copy(db, "f", 1)[1]["data"] == b"\x01"
    assert (store.project_root(pid) / "old.md").read_bytes() == b"\x02"
