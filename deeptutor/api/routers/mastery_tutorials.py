"""Optional pre-outline tutorial projects, scoped to the learner's workspace."""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
import re
import shutil
import time
from typing import Literal
from urllib.parse import urlsplit
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, ValidationError

from deeptutor.api.routers.auth import require_admin
from deeptutor.learning import tutorial_writer as writer
from deeptutor.learning.models import ProjectPolicy
from deeptutor.multi_user.session_handoff import is_loopback_host
from deeptutor.services.path_service import get_path_service
from deeptutor.services.session.migration_lock import exclusive_lock
from deeptutor.services.workspace.context import current_workspace_id

logger = logging.getLogger(__name__)
_tasks: set[asyncio.Task] = set()


class Material(BaseModel):
    kb: str = Field(min_length=1, max_length=512)
    path: str = Field(default="", max_length=1024)


class TutorialRequest(BaseModel):
    goal: str = Field(min_length=1, max_length=2000)
    emoji: str = Field(default="🧭", max_length=16)
    sources: list[Material] = Field(min_length=1, max_length=100)
    target: str = Field(min_length=1, max_length=512)
    project_policy: ProjectPolicy = Field(default_factory=ProjectPolicy)
    feedback: str = Field(default="", max_length=4000)


class TutorialAction(BaseModel):
    action: Literal["plan", "write", "revise", "publish", "retry", "pause", "use"]
    feedback: str = Field(default="", max_length=4000)
    revision: int


def _root() -> Path:
    # The user root is already scoped to this account and content workspace.
    # The secret-only .runtime ACL prevents a sandboxed Windows CLI reading
    # even its own task. Keep drafts outside both it and the public output list.
    return get_path_service().get_user_root() / ".mastery-tutorials"


def _directory(project_id: str) -> Path:
    if re.fullmatch("[a-f0-9]{32}", project_id):
        folder = _root() / project_id
        if (folder / "state.json").is_file() and folder.resolve().parent == _root().resolve():
            return folder
    raise HTTPException(404, "教程任务不存在。")


def _save(folder: Path, state: dict) -> None:
    state["updated"] = time.time()
    writer.write_json(folder / "state.json", state)


def _load(folder: Path) -> dict:
    state = json.loads((folder / "state.json").read_text(encoding="utf-8"))
    heartbeat = folder / "heartbeat"
    if (
        state["status"] == "running"
        and time.time()
        - max(state["updated"], heartbeat.stat().st_mtime if heartbeat.exists() else 0)
        > 90
    ):
        state.update(status="failed", message="任务已中断，可以继续。")
    return state


async def list_tutorials():
    def read():
        projects = []
        for path in _root().glob("*/state.json"):
            try:
                projects.append(_load(_directory(path.parent.name)))
            except (OSError, ValueError, HTTPException):
                logger.warning("Unreadable tutorial project %s", path.parent.name)
        return sorted(projects, key=lambda item: item["updated"], reverse=True)

    return {"projects": await asyncio.to_thread(read)}


def _match_index(kb_dir: Path, digest: str) -> str:
    from deeptutor.knowledge.staging import content_hash

    metadata = kb_dir / "metadata.json"
    if metadata.exists():
        entries = json.loads(metadata.read_text(encoding="utf-8")).get("file_hashes") or {}
        raw = (kb_dir / "raw").resolve()
        for name, value in entries.items():
            if value == digest:
                path = (raw / name).resolve()
                if path.is_relative_to(raw) and path.is_file() and content_hash(path) == digest:
                    return path.relative_to(raw).as_posix()
    return ""


def _target(kb: str) -> Path:
    from deeptutor.api.routers import knowledge

    manager, name, base = knowledge._writable_kb(kb)
    knowledge._assert_kb_writable_or_409(name, knowledge._load_kb_entry_or_404(manager, name))
    return Path(base) / name


async def _publish(folder: Path, state: dict, *, verify_only: bool = False) -> dict:
    from deeptutor.api.routers import knowledge
    from deeptutor.api.utils.task_id_manager import TaskIDManager
    from deeptutor.knowledge.staging import content_hash
    from deeptutor.services.workspace.knowledge import parse_kb_id

    kb = state["target"]
    kb_dir = await asyncio.to_thread(_target, kb)
    pdf = folder / "review.pdf"
    digest = await asyncio.to_thread(content_hash, pdf)
    path = await asyncio.to_thread(_match_index, kb_dir, digest)
    if verify_only and not path:
        raise HTTPException(409, "定稿 PDF 已移动、修改或移除，请核对知识库后再建课。")
    if not path:
        title = re.sub(r"[^\w()-]+", "-", state["proposal"]["title"]).strip("-")[:54]
        filename = f"{title or '完全教程'}-{state['id'][:10]}.pdf"
        # Never overwrite a file edited or added independently in the library.
        existing = kb_dir / "raw" / filename
        if existing.is_symlink() or (
            existing.exists() and await asyncio.to_thread(content_hash, existing) != digest
        ):
            raise ValueError("知识库中已有同名的不同文件，请在知识库中改名后重试。")
        tasks = BackgroundTasks()
        with pdf.open("rb") as stream:
            accepted = await knowledge.upload_files(
                kb,
                tasks,
                files=[UploadFile(file=stream, filename=filename)],
                rag_provider=None,
                rel_paths=None,
                dest_subdir=None,
                image_analysis=None,
            )
        # Run and await the actual pinned parser/indexer, not just acceptance.
        await tasks()
        result = TaskIDManager.get_instance().get_task_metadata(accepted["task_id"])
        if not result or result.get("status") != "completed":
            raise ValueError((result or {}).get("error") or "知识库未完成解析，请检查知识库状态。")
        path = await asyncio.to_thread(_match_index, kb_dir, digest)
        if not path:
            raise ValueError("未找到定稿 PDF 对应的索引，暂不建课。请检查知识库。")

    workspace = (parse_kb_id(kb) or (current_workspace_id(), ""))[0]
    return {
        "kind": "file",
        "source_id": path,
        "label": path[:200],
        "available": True,
        "metadata": {"kb_name": kb, "path": path, "content_workspace_id": workspace},
    }


async def _copy_safely(fn, *args):
    # Cancellation of to_thread alone leaves a writer racing resume/delete.
    thread = asyncio.create_task(asyncio.to_thread(fn, *args))
    try:
        await asyncio.shield(thread)
    except asyncio.CancelledError:
        await thread
        raise


async def _run_stage(folder: Path, state: dict) -> None:
    stage = state["stage"]
    if stage == "publish":
        source = await _publish(folder, state)
        state.update(status="ready", source=source, message="教程已入库，可与导师商议学习大纲。")
        return

    work = folder / "draft"
    if not (work / "sources.json").is_file():
        if work.exists():
            await _copy_safely(shutil.rmtree, work)
        work.mkdir()
        await _copy_safely(writer.prepare_sources, work, state["sources"])
    context = {
        "goal": state["goal"],
        "project_policy": state.get("project_policy", {"mode": "none", "instructions": ""}),
        "proposal": state.get("proposal"),
        "instructions": state["instructions"],
        "revision": state.get("feedback", ""),
    }
    if stage == "plan":
        proposal = await writer.propose(work, context)
        state.update(
            status="plan", proposal=proposal.model_dump(), message="请确认编写范围和章节。"
        )
        return

    def checkpoint(done: int, message: str):
        state.update(completed=done, message=message)
        _save(folder, state)

    if stage == "write":
        message = await writer.compose(work, context, state["completed"], checkpoint)
    else:
        message = await writer.compile_book(work, context)
    temp = folder / "review.tmp"
    await _copy_safely(shutil.copyfile, writer.artifact(work, "delivery.pdf"), temp)
    temp.replace(folder / "review.pdf")
    state.update(status="review", preview=True, message=message)


async def _worker(folder: Path, state: dict):
    task = asyncio.create_task(_run_stage(folder, state))
    try:
        while True:
            done, _ = await asyncio.wait({task}, timeout=2)
            if done:
                await task
                break
            if (folder / "pause").exists() and state["stage"] != "publish":
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                state.update(status="paused", message="已暂停，继续时会保留已完成的章节。")
                break
            (folder / "heartbeat").touch()
    except asyncio.CancelledError:
        task.cancel()
        state.update(status="failed", message="服务中断，可以继续。")
        raise
    except Exception as exc:
        logger.warning("Tutorial %s stopped", state["id"], exc_info=True)
        if isinstance(exc, ValidationError):
            message = "Codex 返回的编写方案格式有误，请重试。"
        elif isinstance(exc, TimeoutError):
            message = "编写超时，可以从上次保存处继续。"
        else:
            message = str(getattr(exc, "detail", "") or exc or "任务中断。")[:1000]
        state.update(status="failed", message=message)
    finally:
        _save(folder, state)


def _start(folder: Path, state: dict, stage: str):
    (folder / "pause").unlink(missing_ok=True)
    message = {
        "plan": "正在核对资料并拟订编写方案",
        "write": "正在准备章节",
        "revise": "正在修订教程并重新编译",
        "publish": "正在按知识库设置解析并建立索引",
    }[stage]
    state.update(stage=stage, status="running", message=message, revision=state["revision"] + 1)
    _save(folder, state)
    task = asyncio.create_task(_worker(folder, state.copy()))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return state


async def new_tutorial(body: TutorialRequest):
    if body.project_policy.mode == "custom" and not body.project_policy.instructions.strip():
        raise HTTPException(422, "请填写自定义项目安排。")
    if not body.goal.strip() or body.target not in {item.kb for item in body.sources}:
        raise HTTPException(422, "请填写目标，并在所选知识库中指定定稿位置。")
    await asyncio.to_thread(_target, body.target)
    project_id = uuid.uuid4().hex
    folder = _root() / project_id
    folder.mkdir(parents=True, exist_ok=False)
    state = {
        **body.model_dump(exclude={"feedback"}),
        "id": project_id,
        "revision": 0,
        "instructions": body.feedback.strip(),
        "preview": False,
        "completed": 0,
    }
    return _start(folder, state, "plan")


async def tutorial_action(project_id: str, body: TutorialAction):
    folder = _directory(project_id)
    if body.action == "use":
        state = _load(folder)
        if state["status"] != "ready" or state["revision"] != body.revision:
            raise HTTPException(409, "请等待教程定稿并完成入库。")
        state["source"] = await _publish(folder, state, verify_only=True)
        return state
    with exclusive_lock(folder / "action.lock"):
        state = _load(folder)
        status, action = state["status"], body.action
        allowed = {
            "plan": {"plan", "write"},
            "review": {"revise", "publish"},
            "running": {"pause"},
            "failed": {"retry"},
            "paused": {"retry"},
        }
        if body.revision != state["revision"] or action not in allowed.get(status, set()):
            raise HTTPException(409, "任务状态已变化，请刷新后重试。")
        if action == "pause":
            if state["stage"] == "publish":
                raise HTTPException(409, "入库期间不能暂停。")
            (folder / "pause").touch()
            return state
        if action == "retry":
            return _start(folder, state, state["stage"])
        if action in {"plan", "revise"} and not body.feedback.strip():
            raise HTTPException(422, "请填写修改意见。")
        if action == "plan":
            state["instructions"] += "\n" + body.feedback.strip()
        state["feedback"] = body.feedback.strip() if action == "revise" else ""
        return _start(folder, state, action)


async def preview_tutorial(project_id: str):
    path = _directory(project_id) / "review.pdf"
    if not path.is_file():
        raise HTTPException(404, "还没有可预览的 PDF。")
    return FileResponse(path, media_type="application/pdf", headers={"Cache-Control": "no-store"})


async def remove_tutorial(project_id: str):
    folder = _directory(project_id)
    with exclusive_lock(folder / "action.lock"):
        if _load(folder)["status"] == "running":
            raise HTTPException(409, "请先暂停编写。")
        (folder / "state.json").rename(folder / "removed.json")
    await asyncio.to_thread(shutil.rmtree, folder)
    return {"removed": True}


async def _local_origin(request: Request):
    # The development API can allow CORS from arbitrary websites. Never let
    # those sites exercise the operator's CLI through an unauthenticated tab.
    from deeptutor.services.auth import AUTH_ENABLED

    if not AUTH_ENABLED and request.client and not is_loopback_host(request.client.host):
        raise HTTPException(403, "请在本机打开 DeepTutor 后使用 Codex。")
    origin = request.headers.get("origin")
    if origin:
        try:
            host = urlsplit(origin).hostname
        except ValueError:
            host = None
        if not host or not is_loopback_host(host):
            raise HTTPException(403, "请在本机打开 DeepTutor 后使用 Codex。")


def register(router: APIRouter):
    # Local Codex executes with the server operator's account.
    for method, suffix, endpoint in (
        ("GET", "", list_tutorials),
        ("POST", "", new_tutorial),
        ("POST", "/{project_id}", tutorial_action),
        ("GET", "/{project_id}/preview", preview_tutorial),
        ("DELETE", "/{project_id}", remove_tutorial),
    ):
        router.add_api_route(
            "/tutorials" + suffix,
            endpoint,
            methods=[method],
            dependencies=[Depends(require_admin), Depends(_local_origin)],
        )
