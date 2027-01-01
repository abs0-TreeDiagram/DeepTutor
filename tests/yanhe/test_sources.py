"""Offline checks for the AutoSlides 5.3 public JSON contract."""

import asyncio
import json
from pathlib import Path
import stat
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from deeptutor.yanhe import sources


def test_status_keeps_account_information_out_of_response(monkeypatch, tmp_path):
    program = tmp_path / "AutoSlides.exe"
    program.touch()
    monkeypatch.setenv("DT_AUTOSLIDES_CLI", str(program))

    def invoke(cmd, **options):
        assert cmd == [str(program), "--cli=autoslides", "--", "yanhe2", "status", "--json"]
        assert not options.get("shell")
        data = {"account": "private", "badge": "identity", "signed_in": True}
        options["stdout"].write(json.dumps({"ok": True, "data": data}).encode())
        return SimpleNamespace(poll=lambda: 0)

    monkeypatch.setattr(sources.subprocess, "Popen", invoke)
    result = asyncio.run(sources.status())
    assert result["available"] and result["signed_in"]
    assert set(result) == {"available", "signed_in", "message"}
    assert "private" not in result["message"]


def test_returns_json_without_waiting_for_electron_to_exit(monkeypatch):
    child = Mock()
    child.poll.return_value = None

    def start(cmd, *, stdout, **kwargs):
        stdout.write(b'{"ok":true,"data":{"signed_in":true}}\n')
        stdout.flush()
        return child

    monkeypatch.setattr(sources.subprocess, "Popen", start)
    assert sources._invoke(["test"], 0)["data"]["signed_in"]
    child.terminate.assert_not_called()
    child.kill.assert_not_called()


def test_windows_blank_line_and_split_payload(monkeypatch):
    child = Mock()

    def start(cmd, *, stdout, **kwargs):
        chunks = iter([b"\r\n", b'{"ok":true,"data":{"signed_in":true}', b"}\r\n"])

        def poll():
            stdout.write(next(chunks, b""))
            stdout.flush()
            return None

        child.poll.side_effect = poll
        return child

    monkeypatch.setattr(sources.subprocess, "Popen", start)
    assert sources._invoke(["test"], 1)["data"]["signed_in"]


def test_json_from_process_without_school_connection():
    result = sources._invoke([sys.executable, "-c", "print('{\"ok\":true}')"], 5)
    assert result == {"ok": True}


def test_windows_wrapper_points_directly_to_installed_exe(tmp_path):
    exe = tmp_path / "Program Files" / "AutoSlides.exe"
    exe.parent.mkdir()
    exe.touch()
    cmd = tmp_path / "autoslides.cmd"
    cmd.write_text(f'@echo off\nrem autoslides-cli-wrapper\nset "APP={exe}"\n', encoding="utf-8")
    assert sources._windows_exe(cmd) == exe
    cmd.write_text('set "APP=other.exe"\n')
    with pytest.raises(ValueError):
        sources._windows_exe(cmd)


def test_only_terminate_our_own_stalled_windows_cli(monkeypatch):
    monkeypatch.setattr(sources, "os", SimpleNamespace(name="nt"))
    command = ["AutoSlides.exe", "--cli=autoslides", "--", "yanhe2", "status", "--json"]
    child = Mock()
    child.poll.return_value = None
    child.wait.side_effect = [subprocess.TimeoutExpired(command, 0.7), 0]
    sources._reap_cli(child, command)
    child.terminate.assert_called_once_with()
    assert [args.kwargs["timeout"] for args in child.wait.call_args_list] == [0.7, 2]
    for other in (["AutoSlides.exe"], ["app.exe", *command[1:]], ["AutoSlides.exe", "--json"]):
        proc = Mock()
        proc.poll.return_value = None
        sources._reap_cli(proc, other)
        proc.terminate.assert_not_called()


def test_explicit_cli_must_use_absolute_path(monkeypatch):
    monkeypatch.setenv("DT_AUTOSLIDES_CLI", "autoslides.cmd")
    result = asyncio.run(sources.status())
    assert not result["available"] and not result["signed_in"]
    assert "绝对路径" in result["message"]


def test_page_through_courses_and_map_lecture_fields(monkeypatch):
    course = {"id": "71", "title": "数学", "teacher": "李老师", "term": "秋", "college": "理学院"}
    lesson = {"course_id": "71", "title": "数学", "started_at": "2026-12-01 09:00:00"}
    run = AsyncMock(
        side_effect=[
            {"signed_in": False},
            {"page": 1, "last_page": 2, "courses": [course]},
            {"page": 2, "last_page": 2, "courses": [course, {**course, "id": "72"}]},
            {
                "sessions": [
                    {**lesson, "id": "1", "status": "playable", "subtitle": "第 1 讲"},
                    {**lesson, "id": "2", "status": "live"},
                    {**lesson, "id": "3", "status": "upcoming"},
                ]
            },
        ]
    )
    monkeypatch.setattr(sources, "_run", run)
    status = asyncio.run(sources.status())
    assert status["available"] and not status["signed_in"]
    rows = asyncio.run(sources.courses())
    assert [r["id"] for r in rows] == ["71", "72"]
    assert rows[0] == {"id": "71", "title": "数学", "teacher": "李老师", "term": "秋"}
    assert run.await_args.args == ("yanhe2", "mine", "--limit", "100", "--page", "2")
    assert asyncio.run(sources.sessions("71")) == [
        {"id": "1", "title": "第 1 讲", "date": "2026-12-01 09:00:00"}
    ]


@pytest.mark.parametrize("identifier", ["", "0xxx", "1;ls", "1 2", "课程", "1" * 13, "--force"])
def test_non_numeric_identifiers_never_reach_cli(identifier, monkeypatch):
    run = AsyncMock()
    monkeypatch.setattr(sources, "_run", run)
    with pytest.raises(ValueError):
        asyncio.run(sources.sessions(identifier))
    with pytest.raises(ValueError):
        asyncio.run(sources.download("1", identifier, "screen"))
    with pytest.raises(ValueError):
        asyncio.run(sources.download("1", "2", "both"))
    run.assert_not_called()


def test_caption_alignment_failure_is_actionable_and_never_guesses(monkeypatch):
    monkeypatch.setattr(sources, "_command", lambda: ["autoslides"])

    def invoke(cmd, timeout):
        assert "--fallback-delay" not in cmd
        error = {"code": "caption_timing_unknown", "message": "private"}
        payload = {"ok": False, "data": {"items": [{"status": "failed", "error": error}]}}
        return payload

    monkeypatch.setattr(sources, "_invoke", invoke)
    with pytest.raises(ValueError, match="字幕延迟") as err:
        asyncio.run(sources.download("71", "86", "subtitles"))
    assert "private" not in str(err.value)


def item(path: Path, status: str, kind="screen", **fields):
    return {
        "output_dir": str(path.parent),
        "items": [
            {
                "item_id": "task1" if status == "downloaded" else None,
                "course_id": "71",
                "session_id": "86",
                "stream": kind,
                "path": str(path),
                "status": status,
                **fields,
            }
        ],
        "dry_run": status == "planned",
        "waited": True,
    }


@pytest.mark.parametrize("kind", ["camera", "screen", "subtitles"])
def test_only_fresh_paths_are_eligible_for_adoption(tmp_path, monkeypatch, kind):
    path = tmp_path / ("课次.srt" if kind == "subtitles" else "课次.mp4")

    async def invoke(*args, **kwargs):
        if args == ("downloads",):
            return {"items": []}
        assert args[:6] == ("yanhe2", "download", "71", "86", "--stream", kind)
        if "--dry-run" in args:
            return item(path, "skipped" if path.exists() else "planned", kind)
        assert "--force" not in args
        path.write_bytes(b"test")
        return item(path, "downloaded", kind)

    monkeypatch.setattr(sources, "_run", invoke)
    assert asyncio.run(sources.download_info("71", "86", kind)) == (path, True)
    assert asyncio.run(sources.download_info("71", "86", kind)) == (path, False)
    assert asyncio.run(sources.download("71", "86", kind)) == path


@pytest.mark.parametrize(
    "case", ["already_queued", "already_exists", "busy", "will_extract", "skipped", "unknown"]
)
def test_never_move_files_owned_by_autoslides(tmp_path, monkeypatch, case):
    target = tmp_path / "课次.mp4"
    if case == "already_exists":
        target.write_bytes(b"old")

    async def invoke(*args, **kwargs):
        if args == ("downloads",):
            return {"items": [{"item_id": "task1"}] if case == "already_queued" else []}
        if "--dry-run" in args:
            return item(target, "planned")
        if not target.exists():
            target.write_bytes(b"video")
        status = "skipped" if case == "skipped" else "downloaded"
        details = {"extraction": {"state": "extracting"}} if case == "busy" else {}
        if case == "will_extract":
            details["extraction_plan"] = {"will_extract": True}
        if case == "unknown":
            details["item_id"] = None
        return item(target, status, **details)

    monkeypatch.setattr(sources, "_run", invoke)
    assert asyncio.run(sources.download_info("71", "86", "screen")) == (target, False)


def test_reject_wrong_course_and_unrelated_paths(monkeypatch, tmp_path):
    base = tmp_path / "downloads"
    base.mkdir()
    path = tmp_path / "other.mp4"
    path.write_bytes(b"video")
    for raw in [path, base / ".." / path.name, base / "file.txt", base / "missing.mp4"]:
        data = {**item(raw, "skipped"), "output_dir": str(base)}
        monkeypatch.setattr(sources, "_run", AsyncMock(return_value=data))
        with pytest.raises(ValueError):
            asyncio.run(sources.download("71", "86", "screen"))
    monkeypatch.setattr(sources, "_run", AsyncMock(return_value=item(path, "skipped")))
    with pytest.raises(ValueError):
        asyncio.run(sources.download("72", "86", "screen"))


def test_reject_output_directory_change_before_download(monkeypatch, tmp_path):
    target = tmp_path / "video.mp4"
    run = AsyncMock(
        side_effect=[
            item(target, "planned"),
            {"items": [], "output_dir": str(tmp_path / "changed")},
        ]
    )
    monkeypatch.setattr(sources, "_run", run)
    with pytest.raises(ValueError, match="路径"):
        asyncio.run(sources.download("71", "86", "screen"))
    assert run.await_count == 2


def test_reject_redirected_files(tmp_path, monkeypatch):
    path = tmp_path / "record.mp4"
    path.write_bytes(b"video")
    lstat = Path.lstat

    def redirect_parent(current):
        if current == tmp_path:
            return SimpleNamespace(
                st_mode=stat.S_IFDIR, st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT
            )
        return lstat(current)

    monkeypatch.setattr(Path, "lstat", redirect_parent)
    monkeypatch.setattr(sources, "_run", AsyncMock(return_value=item(path, "skipped")))
    with pytest.raises(ValueError, match="路径"):
        asyncio.run(sources.download("71", "86", "screen"))
