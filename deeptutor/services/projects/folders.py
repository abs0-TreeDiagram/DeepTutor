"""Private project directories, with undo for an aborted SQLite transaction."""

from __future__ import annotations

from contextlib import ExitStack
from pathlib import Path
import re
import stat
from tempfile import TemporaryDirectory
import uuid

from .documents import relative_name


def guard_entry(path: Path) -> None:
    """Reject device files, aliases and links before copying project data."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode))
        or (stat.S_ISREG(info.st_mode) and info.st_nlink != 1)
    ):
        raise ValueError("项目中不允许链接或设备文件。")


def checked_path(base: Path, pid: str, name: str = "") -> Path:
    if not re.fullmatch("[0-9a-f]{32}", pid):
        raise ValueError("项目编号无效。")
    path = base
    parts = relative_name(name).split("/") if name else []
    for part in ("folders", pid, *parts):
        path /= part
        guard_entry(path)
    if path.resolve() != path:
        raise ValueError("项目路径不能重定向。")
    return path


class Changes:
    """The caller holds BEGIN IMMEDIATE until publication or rollback."""

    def __init__(self, base: Path):
        self.base = base
        self.undo = ExitStack()
        self._backup: TemporaryDirectory | None = None

    def _save(self, path: Path):
        if not self._backup:
            self._backup = TemporaryDirectory(dir=self.base, prefix=".undo-")
        old = Path(self._backup.name) / uuid.uuid4().hex
        path.rename(old)
        self.undo.callback(old.rename, path)

    def mkdir(self, pid: str, name: str = ""):
        path = checked_path(self.base, pid, name)
        if not path.exists():
            path.mkdir(parents=True)
            self.undo.callback(path.rmdir)
        elif not path.is_dir():
            raise ValueError("此路径已存在同名文件。")

    def write(self, pid: str, name: str, data: bytes, *, replace: bool):
        path = checked_path(self.base, pid, name)
        if path.exists():
            if not replace or not path.is_file():
                raise ValueError("目标位置已被使用，请更换文件名。")
            self._save(path)
        with path.open("xb") as stream:
            self.undo.callback(path.unlink)
            stream.write(data)

    def remove(self, pid: str, name: str, *, folder: bool = False):
        path = checked_path(self.base, pid, name)
        if folder:
            path.rmdir()
            self.undo.callback(path.mkdir)
        elif path.is_file():
            self._save(path)

    def delete_project(self, pid: str):
        path = checked_path(self.base, pid)
        if path.is_dir():
            self._save(path)

    def close(self):
        if self._backup:
            self._backup.cleanup()
