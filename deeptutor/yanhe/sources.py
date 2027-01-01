"""Use the signed-in AutoSlides desktop client through its public JSON CLI."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import threading
import time

_SIGN_IN = "请在 AutoSlides 中登录延河 2.0，再刷新课程。"
_BAD_DATA = "AutoSlides 返回的数据不完整，请检查版本后重试。"
_BAD_PATH = "无法确认下载文件位于 AutoSlides 输出目录内，请检查文件路径。"
_ERRORS = {
    "sign_in_required": _SIGN_IN,
    "yanhe2_sign_in_required": _SIGN_IN,
    "app_not_running": "请启动 AutoSlides 后重试。",
    "app_version_mismatch": "请重启 AutoSlides 使更新生效。",
    "cli_control_disabled": "请在 AutoSlides 的设置中允许命令行控制。",
    "usage": "请更新到支持延河 2.0 的 AutoSlides 版本。",
    "network": "AutoSlides 无法连接延河课堂，请检查网络。",
    "rate_limited": "延河课堂暂时限制了请求频率，请稍后再试。",
    "not_found": "未找到这门课程或课次，请重新同步。",
    "no_recording": "这节课暂时没有该路录像，可以尝试另一种画面。",
    "no_transcript": "延河课堂暂未提供这节课的字幕。",
    "caption_timing_unknown": "字幕无法自动对齐，请在 AutoSlides 中核对字幕延迟后再导入。",
}


def _windows_candidates():
    import winreg

    local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
    # The NSIS installer can register only DisplayIcon for a custom location.
    uninstall = (
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall\951dd247-005a-5ffe-b2c8-0836e2ff1c3a"
    )
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, uninstall) as key:
                icon, _ = winreg.QueryValueEx(key, "DisplayIcon")
                yield Path(icon.split(",0")[0].strip('"')).with_name("AutoSlides.exe")
        except (OSError, ValueError):
            continue
    yield local / "Programs/AutoSlides/AutoSlides.exe"
    if os.environ.get("ProgramFiles"):
        yield Path(os.environ["ProgramFiles"]) / "AutoSlides/AutoSlides.exe"
    yield local / "Microsoft/WindowsApps/autoslides.cmd"
    yield local / "AutoSlides/bin/autoslides.cmd"


def _windows_exe(wrapper: Path) -> Path:
    # Avoid a cmd.exe child that would outlive its download and hide the CLI's PID.
    try:
        script = wrapper.read_text(encoding="utf-8-sig")
        app = re.search(r'^set "APP=([^"\r\n]+)"', script, re.MULTILINE)
        if app and "autoslides-cli-wrapper" in script:
            path = Path(app[1].replace("%%", "%"))
            if path.name.lower() == "autoslides.exe" and path.is_absolute() and path.is_file():
                return path
    except (OSError, UnicodeError):
        pass
    raise ValueError("请重新安装 AutoSlides 命令行工具，或指定 AutoSlides.exe 的完整路径。")


def _command() -> list[str]:
    explicit = os.environ.get("DT_AUTOSLIDES_CLI", "").strip()
    if explicit:
        path = Path(explicit)
        if not path.is_absolute() or not path.is_file():
            raise ValueError("请将 DT_AUTOSLIDES_CLI 设为 AutoSlides 命令的有效绝对路径。")
    else:
        path = None
        if os.name == "nt":
            path = next((p for p in _windows_candidates() if p.is_absolute() and p.is_file()), None)
        if not path and (found := shutil.which("autoslides")):
            path = Path(found)
        if not path:
            raise ValueError("请安装 AutoSlides，并在设置的「扩展」中安装命令行工具。")
    if os.name == "nt" and path.suffix.lower() in (".cmd", ".bat"):
        path = _windows_exe(path)
    # The Windows CLI wrapper normally adds these switches to the desktop exe.
    if path.name.lower() == "autoslides.exe":
        return [str(path), "--cli=autoslides", "--"]
    return [str(path)]


def _error(payload: dict) -> ValueError:
    error = payload.get("error") or {}
    code = error.get("code") if isinstance(error, dict) else None
    data = payload.get("data")
    items = data.get("items") if isinstance(data, dict) else None
    if isinstance(items, list) and len(items) == 1 and isinstance(items[0], dict):
        detail = items[0].get("error")
        if isinstance(detail, dict) and detail.get("code"):
            code = detail["code"]
    return ValueError(_ERRORS.get(str(code), "操作失败，请查看 AutoSlides 中的课程或下载状态。"))


def _reap_cli(proc: subprocess.Popen, command: list[str]) -> None:
    if proc.poll() is not None:
        return
    if (
        os.name == "nt"
        and Path(command[0]).name.lower() == "autoslides.exe"
        and command[1:3] == ["--cli=autoslides", "--"]
        and command[-1] == "--json"
    ):
        try:
            proc.wait(timeout=0.7)
            return
        except subprocess.TimeoutExpired:
            # Electron can hang while removing sessionData before calling app.exit().
            # Only this short-lived command, never the GUI or any child by name.
            try:
                proc.terminate()
                proc.wait(timeout=2)
                return
            except (OSError, subprocess.TimeoutExpired):
                pass
    threading.Thread(target=proc.wait, daemon=True).start()


def _invoke(command: list[str], timeout: int) -> dict:
    # Electron children can keep stdout open beyond the CLI's lifetime on Windows.
    # One newline-terminated JSON object is the entire public CLI response. Never
    # wait for EOF. AutoSlides 5.3 puts each CLI session under its OS temp path.
    with (
        tempfile.TemporaryDirectory(
            prefix="deeptutor-autoslides-", ignore_cleanup_errors=True
        ) as tmp,
        tempfile.TemporaryFile(dir=tmp) as output,
    ):
        proc = subprocess.Popen(
            command,
            shell=False,
            env={**os.environ, "TEMP": tmp, "TMP": tmp, "TMPDIR": tmp},
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        deadline = time.monotonic() + timeout
        try:
            size = 0
            while True:
                code = proc.poll()
                length = os.fstat(output.fileno()).st_size
                if length != size or code is not None:
                    size = length
                    output.seek(0)
                    raw = output.read()
                    if code is not None:
                        return json.loads(raw)
                    if raw.strip() and raw.rstrip().endswith(b"}"):
                        try:
                            return json.loads(raw)
                        except json.JSONDecodeError:
                            # A flush can stop after an inner object, before the final brace.
                            pass
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(command, timeout)
                time.sleep(0.1 if timeout <= 60 else 0.4)
        finally:
            _reap_cli(proc, command)


async def _run(*args: str, timeout: int = 60) -> dict:
    # Windows servers can run a selector loop without asyncio subprocess support.
    try:
        payload = await asyncio.to_thread(_invoke, [*_command(), *args, "--json"], timeout)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("等待 AutoSlides 超时，请检查应用中的任务状态后再试。") from exc
    except OSError as exc:
        raise ValueError("无法启动 AutoSlides，请检查安装位置。") from exc
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(_BAD_DATA) from exc
    if not isinstance(payload, dict):
        raise ValueError(_BAD_DATA)
    if payload.get("ok") is not True:
        raise _error(payload)
    if not isinstance(payload.get("data"), dict):
        raise ValueError(_BAD_DATA)
    return payload["data"]


async def status() -> dict:
    try:
        data = await _run("yanhe2", "status", timeout=20)
        if not isinstance(data.get("signed_in"), bool):
            raise ValueError(_BAD_DATA)
        signed_in = data["signed_in"]
        return {
            "available": True,
            "signed_in": signed_in,
            "message": "已连接 AutoSlides，延河 2.0 已登录。" if signed_in else _SIGN_IN,
        }
    except ValueError as exc:
        return {"available": False, "signed_in": False, "message": str(exc)}


def _id(value: object) -> str:
    # AutoSlides handles only numeric Yanhe 2.0 IDs, never links or old-platform IDs.
    if not re.fullmatch(r"[0-9]{1,12}", str(value)):
        raise ValueError("延河 2.0 课程或课次编号无效。")
    return str(value)


def _rows(data: dict, key: str) -> list[dict]:
    rows = data.get(key)
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError(_BAD_DATA)
    return rows


async def courses() -> list[dict]:
    result = {}
    for page in range(1, 101):
        data = await _run("yanhe2", "mine", "--limit", "100", "--page", str(page))
        for row in _rows(data, "courses"):
            key = _id(row.get("id"))
            result[key] = {
                "id": key,
                "title": row.get("title") or f"课程 {key}",
                "teacher": row.get("teacher") or "",
                "term": row.get("term") or "",
            }
        last = data.get("last_page")
        if data.get("page") != page or not isinstance(last, int):
            raise ValueError(_BAD_DATA)
        if page >= last:
            return list(result.values())
    raise ValueError("AutoSlides 课程列表超出了可同步的页数。")


async def sessions(course_id: str) -> list[dict]:
    course_id = _id(course_id)
    data = await _run("yanhe2", "course", course_id)
    result = []
    for row in _rows(data, "sessions"):
        if str(row.get("course_id")) != course_id:
            raise ValueError(_BAD_DATA)
        if row.get("status") in ("live", "upcoming"):
            continue
        key = _id(row.get("id"))
        result.append(
            {
                "id": key,
                "title": row.get("subtitle") or row.get("title") or f"课次 {key}",
                "date": row.get("started_at") or "",
            }
        )
    return result


def _checked_path(root: str, raw: str, kind: str, *, planned: bool) -> Path:
    """Reject traversal, redirects (including Windows junctions) and non-media files."""
    if not isinstance(root, str) or not isinstance(raw, str):
        raise ValueError(_BAD_PATH)
    base, path = Path(root), Path(raw)
    if (
        not base.is_absolute()
        or not path.is_relative_to(base)
        or ".." in path.parts
        or path.suffix.lower() != (".srt" if kind == "subtitles" else ".mp4")
        or (os.name == "nt" and (path.drive.startswith("\\\\") or ":" in str(path)[2:]))
    ):
        raise ValueError(_BAD_PATH)
    try:
        current = Path(path.anchor)
        for part in path.parts[1:]:
            current /= part
            try:
                info = current.lstat()
            except FileNotFoundError:
                if planned:
                    break
                raise
            if stat.S_ISLNK(info.st_mode) or (
                getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            ):
                raise ValueError(_BAD_PATH)
        if not path.resolve().is_relative_to(base.resolve(strict=not planned)):
            raise ValueError(_BAD_PATH)
        if not planned and (not path.is_file() or path.stat().st_size == 0):
            raise ValueError("AutoSlides 未生成有效的下载文件。")
    except (OSError, RuntimeError) as exc:
        raise ValueError(_BAD_PATH) from exc
    return path


def _download_item(data: dict, course_id: str, session_id: str, kind: str) -> dict:
    rows = _rows(data, "items")
    if len(rows) != 1:
        raise ValueError(_BAD_DATA)
    row = rows[0]
    if row.get("status") == "failed":
        raise _error({"data": data})
    if (row.get("course_id"), row.get("session_id"), row.get("stream")) != (
        course_id,
        session_id,
        kind,
    ):
        raise ValueError(_BAD_DATA)
    return row


async def download_info(course_id: str, session_id: str, kind: str) -> tuple[Path, bool]:
    """Return an existing file or a download, with permission to adopt only a new file."""
    course_id, session_id = _id(course_id), _id(session_id)
    if kind not in ("screen", "camera", "subtitles"):
        raise ValueError("仅支持屏幕录像、教室录像和课堂字幕。")
    args = ("yanhe2", "download", course_id, session_id, "--stream", kind)
    plan = await _run(*args, "--dry-run")
    item = _download_item(plan, course_id, session_id, kind)
    if item.get("status") == "skipped":
        return _checked_path(plan.get("output_dir"), item.get("path"), kind, planned=False), False
    if plan.get("dry_run") is not True or item.get("status") != "planned":
        raise ValueError(_BAD_DATA)
    target = _checked_path(plan.get("output_dir"), item.get("path"), kind, planned=True)
    # A download can follow a pre-existing task and report "downloaded" for it too.
    # Before enqueueing, note the other tasks without cancelling or modifying them.
    queue = await _run("downloads")
    if queue.get("output_dir") and Path(queue["output_dir"]) != Path(plan["output_dir"]):
        raise ValueError(_BAD_PATH)
    existing = {row.get("item_id") for row in _rows(queue, "items")}
    was_absent = not os.path.lexists(target)
    data = await _run(*args, timeout=7200)
    item = _download_item(data, course_id, session_id, kind)
    if item.get("status") not in ("downloaded", "skipped") or data.get("dry_run") is not False:
        raise ValueError("下载尚未完成，请在 AutoSlides 中查看进度。")
    path = _checked_path(data.get("output_dir"), item.get("path"), kind, planned=False)
    if data["output_dir"] != plan["output_dir"] or path != target:
        raise ValueError(_BAD_PATH)
    extracting = (item.get("extraction_plan") or {}).get("will_extract")
    state = (item.get("extraction") or {}).get("state")
    new = (
        was_absent
        and item["status"] == "downloaded"
        and data.get("waited") is True
        and bool(item.get("item_id"))
        and item["item_id"] not in existing
        and (state in ("completed", "error", "cancelled") or (not extracting and state is None))
        and path.stat().st_nlink == 1
    )
    return path, new


async def download(course_id: str, session_id: str, kind: str) -> Path:
    path, _ = await download_info(course_id, session_id, kind)
    return path
