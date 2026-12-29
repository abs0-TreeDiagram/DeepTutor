"""Course-scoped projects, including read-only access after outline removal."""

import asyncio
from contextlib import contextmanager
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from deeptutor.learning import project_workspace as projects
from deeptutor.learning.storage import LearningStore, LearningStoreError

router = APIRouter()
ROOT = "/{path_id}/{kp_id}"


class Operation(BaseModel):
    revision: int = Field(ge=0)
    action: Literal["chat", "grade", "master", "revoke", "close", "reopen", "delete", "companion"]
    companion: str = Field(default="", max_length=256)
    version_id: str | None = Field(default=None, max_length=100)
    message: str = Field(default="", max_length=16000)
    main_ids: list[str] = Field(default_factory=list, max_length=6)
    llm_selection: dict | None = None


@contextmanager
def errors():
    try:
        yield
    except KeyError as exc:
        raise HTTPException(404, "项目或成果已不存在。") from exc
    except (projects.StaleProject, LearningStoreError) as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{path_id}")
def list_projects(path_id: str):
    with errors():
        return projects.list_workspaces(LearningStore(), path_id)


@router.get(ROOT)
def workspace(path_id: str, kp_id: str):
    with errors():
        return projects.workspace(LearningStore(), path_id, kp_id)


@router.get(ROOT + "/main")
def main(path_id: str, kp_id: str, before: int | None = None):
    with errors():
        return projects.main_messages(LearningStore(), path_id, kp_id, before=before)


@router.post(ROOT)
async def operate(path_id: str, kp_id: str, payload: Operation):
    with errors():
        store = await asyncio.to_thread(LearningStore)
        cmd = payload.model_dump()
        reply = None
        if payload.action in ("chat", "grade"):
            try:
                reply = await projects.ask(store, path_id, kp_id, cmd)
            except (KeyError, ValueError, LearningStoreError):
                raise
            except Exception as exc:
                raise HTTPException(502, "导师请求失败，本次未保存，请稍后重试。") from exc
        state = await asyncio.to_thread(projects.change, store, path_id, kp_id, cmd, reply=reply)
        if reply:
            from deeptutor.services.memory.forest import schedule_maintenance

            schedule_maintenance()
        return state


@router.post(ROOT + "/upload")
async def upload(
    path_id: str,
    kp_id: str,
    revision: int = Form(ge=0),
    name: str = Form("", max_length=120),
    files: list[UploadFile] = File(...),
):
    if not 1 <= len(files) <= 10:
        raise HTTPException(422, "每份成果限 1 至 10 个文件。")
    data = []
    names = set()
    remaining = 32 * 1024 * 1024
    for item in files:
        filename = (item.filename or "").replace("\\", "/").split("/")[-1].strip()
        if (
            not filename
            or len(filename) > 200
            or any(ord(c) < 32 for c in filename)
            or filename in names
        ):
            raise HTTPException(422, "文件名无效或重复。")
        names.add(filename)
        content = await item.read(remaining + 1)
        remaining -= len(content)
        if remaining < 0:
            raise HTTPException(413, "单份成果不能超过 32 MiB。")
        data.append((filename, content))
    with errors():
        return await asyncio.to_thread(
            projects.change,
            LearningStore(),
            path_id,
            kp_id,
            {"revision": revision, "action": "upload", "name": name},
            files=data,
        )


@router.get(ROOT + "/{version_id}/files/{index}")
def download(path_id: str, kp_id: str, version_id: str, index: int):
    with errors():
        name, data = projects.download(LearningStore(), path_id, kp_id, version_id, index)
        return Response(
            data,
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store",
            },
        )
