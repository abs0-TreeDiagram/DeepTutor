"""A single, server-bound folder tool. Programs exchange copies via the turn's exec folder."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from deeptutor.core.tool_protocol import BaseTool, ToolDefinition, ToolParameter, ToolResult

from . import store
from .access import Grant
from .documents import MAX_BYTES, relative_name
from .folders import guard_entry


def _exchange_path(root: str, name: str) -> Path:
    if not root:
        raise ValueError("本轮没有可用的执行目录。")
    path = Path(root)
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("执行目录无效。")
    for part in ("exec", *relative_name(name).split("/")):
        path /= part
        guard_entry(path)
    return path


def _files(db, pid, shared):
    if shared:
        files = db.execute(
            store.FILE_SELECT + " WHERE f.project IS NULL AND f.archived=0 ORDER BY f.name"
        )
        return {"files": [dict(r) for r in files], "folders": []}
    return store.list_paths(db, pid)


def _read(db, pid, path, shared):
    if shared:
        row = store.required(
            db, "SELECT id FROM files WHERE project IS NULL AND archived=0 AND name=?", (path,)
        )
        return store.read_copy(db, row["id"])
    return store.read_path(db, pid, path)


def _execute(grant: Grant, turn_dir: str, args: dict) -> dict:
    if not isinstance(grant, Grant):
        raise store.Conflict("本轮未获得项目授权。")
    action = args["action"]
    pid = grant.project
    shared = bool(args.get("shared")) or not pid
    write = action not in ("list", "read", "stage")
    if shared and write:
        raise store.Conflict("共享资料只供读取。请先选择要写入的项目。")
    path = str(args.get("path") or "")
    offset = max(0, int(args.get("offset") or 0))
    version = int(args.get("version") or 0)
    with store.transaction(write=write) as db:
        grant.check(db)
        if action == "list":
            listing = _files(db, pid, shared)
            entries = [{"folder": d} for d in listing["folders"]]
            entries.extend(
                {k: row[k] for k in ("name", "version", "size", "kind")} for row in listing["files"]
            )
            return {
                "shared": shared,
                "total": len(entries),
                "entries": entries[offset : offset + 100],
            }
        if action in ("mkdir", "rmdir"):
            operation = store.create_folder if action == "mkdir" else store.remove_folder
            operation(db, pid, path)
            return {"folder": path, "action": action}
        if action in ("read", "stage", "move", "trash", "append"):
            info, copy = _read(db, pid, path, shared)
            if action == "read":
                text = copy["body"]
                return {
                    "path": path,
                    "version": info["version"],
                    "size": info["size"],
                    "text_length": len(text),
                    "text": text[offset : offset + 16000],
                    "editable": bool(info["editable"]),
                }
            if action == "stage":
                # Never let exec or a model pick an arbitrary host path or modify a source in place.
                name = "input-" + store.new_id()[:10] + "/" + path.split("/")[-1]
                dest = _exchange_path(turn_dir, name)
                dest.parent.mkdir(parents=True, exist_ok=False)
                with dest.open("xb") as stream:
                    stream.write(copy["data"])
                return {"exec_path": name, "version": info["version"]}
            if info["version"] != version:
                raise store.Conflict("请先读取最新文件，并提供对应的 version。")
            if action == "trash":
                store.archive_file(db, info["id"], version, True)
                return {"trashed": path}
            if action == "move":
                path = args["destination"]
                store.move_file(db, info["id"], version, path, author="assistant")
                saved = store.file_info(db, info["id"])
                return {"path": saved["name"], "version": saved["version"]}
        if action == "save_output":
            with _exchange_path(turn_dir, args["exec_path"]).open("rb") as f:
                data = f.read(MAX_BYTES + 1)
        elif action in ("write", "append"):
            if not isinstance(args.get("content"), str):
                raise ValueError("写入时需要提供文本内容。")
            data = args["content"].encode()
            if action == "append":
                if not info["editable"]:
                    raise ValueError("只能追加可编辑文本。")
                data = copy["data"] + data
        else:
            raise ValueError("不支持此文件操作。")
        fid = store.write_path(db, pid, path, data, version=version)
        return {"path": path, "version": store.file_info(db, fid)["version"]}


class ProjectFilesTool(BaseTool):
    def get_definition(self) -> ToolDefinition:
        return ToolDefinition(
            name="project_files",
            description=(
                "Manage files in the learner-selected study project. List first. Use the latest "
                "version to update, append, move or trash. On conflict re-read before merging. "
                "Shared materials are read-only. Use stage to copy a file into this turn's exec "
                "directory for Python, save_output to persist an exec result. Never access project "
                "storage directly. Use rmdir only for empty folders."
            ),
            parameters=[
                ToolParameter(
                    "action",
                    "string",
                    "Operation",
                    enum=[
                        "list",
                        "read",
                        "write",
                        "append",
                        "move",
                        "trash",
                        "mkdir",
                        "rmdir",
                        "stage",
                        "save_output",
                    ],
                ),
                ToolParameter("path", "string", "Project-relative path, e.g. notes/day1.md", False),
                ToolParameter(
                    "version", "integer", "Current version for changes, 0 for a new file", False
                ),
                ToolParameter("content", "string", "UTF-8 text to write or append", False),
                ToolParameter("destination", "string", "New relative path for move", False),
                ToolParameter(
                    "exec_path",
                    "string",
                    "Path relative to the current exec directory for save_output",
                    False,
                ),
                ToolParameter(
                    "shared", "boolean", "Access shared materials for list, read or stage", False
                ),
                ToolParameter(
                    "offset", "integer", "Start at this character for read or entry for list", False
                ),
            ],
        )

    async def execute(self, **kwargs) -> ToolResult:
        try:
            result = await asyncio.to_thread(
                _execute, kwargs.get("_project_grant"), kwargs.get("_workspace_dir", ""), kwargs
            )
        except (ValueError, TypeError) as exc:
            return ToolResult(content=str(exc), success=False)
        except (KeyError, OSError):
            return ToolResult(
                content="文件、项目或参数不存在，或文件暂时不可用。请重新查看目录。", success=False
            )
        return ToolResult(content=json.dumps(result, ensure_ascii=False))
