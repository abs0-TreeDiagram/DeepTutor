"""Project vault, calendar plans, and run history in the authenticated workspace."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from deeptutor.api.routers.session_plans import router as session_plans_router
from deeptutor.api.utils.http_headers import content_disposition
from deeptutor.services.projects import access, runner, schedule, store
from deeptutor.services.projects.documents import MAX_BYTES, MAX_TEXT, display_name

router = APIRouter()
# Keep the router lifecycle-free so the lazy route index can include it.
router.routes.extend(session_plans_router.routes)


class NewProject(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    goal: str = Field(default="", max_length=6000)
    source: str = Field(default="", max_length=200)
    plan: schedule.Plan | None = None


class EditProject(BaseModel):
    revision: int
    archived: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=100)
    goal: str | None = Field(default=None, max_length=6000)


class TextFile(BaseModel):
    name: str = Field(max_length=500)
    body: str = Field(max_length=MAX_TEXT)
    project: str | None = None
    file_id: str | None = None
    version: int | None = None


class Archive(BaseModel):
    version: int
    archived: bool


class Revision(BaseModel):
    revision: int


class MoveFile(BaseModel):
    name: str = Field(min_length=1, max_length=500)
    version: int


class Folder(BaseModel):
    project: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=500)


class Selection(BaseModel):
    session_id: str = Field(min_length=1, max_length=200)
    project: str = Field(max_length=64)


@contextmanager
def errors():
    try:
        yield
    except KeyError as exc:
        raise HTTPException(404, "未找到该项目、文件或计划。") from exc
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("")
def overview(draft: str = ""):
    with errors(), store.transaction() as db:
        return {
            **store.overview(db),
            "plans": [
                schedule.job_info(job) for job in schedule.jobs() if not job.owner.session_id
            ],
            "archived": store.managed_scope().archived,
            "draft": schedule.get_draft(db, draft) if draft else None,
        }


@router.get("/selection")
def selection(session_id: str = ""):
    with errors(), store.transaction() as db:
        archived = store.managed_scope().archived
        projects = (
            []
            if archived
            else [
                dict(row)
                for row in db.execute(
                    "SELECT id,name FROM projects WHERE archived=0 ORDER BY updated DESC"
                )
            ]
        )
        return {
            "projects": projects,
            "project": access.selection_id(db, session_id) if session_id and not archived else "",
            "archived": archived,
        }


@router.put("/selection")
async def select_project(payload: Selection):
    from deeptutor.services.session import get_session_store

    session = await get_session_store().get_session(payload.session_id)
    if not session:
        raise HTTPException(404, "当前工作区中没有这段对话。")
    prefs = session.get("preferences") or {}
    if prefs.get("lifelong_state", "open") != "open" or prefs.get("archived"):
        raise HTTPException(409, "该对话已结束或归档。")
    if prefs.get("session_kind") == "selection_tutor":
        raise HTTPException(409, "侧边对话不使用项目授权。")

    def bind():
        with errors(), store.transaction(write=True) as db:
            pid, _ = access.select(db, payload.session_id, payload.project)
            return {"project": pid}

    return await asyncio.to_thread(bind)


@router.post("")
def create(payload: NewProject):
    with errors(), store.transaction(write=True) as db:
        pid = store.create_project(db, payload.name, payload.goal, payload.source)
        if payload.plan:
            schedule.save_plan(db, pid, payload.plan)
        return {"id": pid}


@router.patch("/items/{pid}")
def update(pid: str, payload: EditProject):
    with errors(), store.transaction(write=True) as db:
        store.update_project(db, pid, **payload.model_dump())
        if payload.archived:
            schedule.pause_jobs(pid=pid)
        return {"id": pid}


@router.delete("/items/{pid}")
def delete_project(pid: str, payload: Revision):
    with errors(), store.transaction(write=True) as db:
        store.delete_project(db, pid, payload.revision)
        schedule.cancel_jobs(pid=pid)
        return {"ok": True}


@router.post("/folders")
def create_folder(payload: Folder):
    with errors(), store.transaction(write=True) as db:
        store.create_folder(db, payload.project, payload.name)
        return {"ok": True}


@router.delete("/folders")
def remove_folder(payload: Folder):
    with errors(), store.transaction(write=True) as db:
        store.remove_folder(db, payload.project, payload.name)
        return {"ok": True}


@router.post("/files/{fid}/move")
def move_file(fid: str, payload: MoveFile):
    with errors(), store.transaction(write=True) as db:
        store.move_file(db, fid, payload.version, payload.name)
        return {"id": fid}


@router.put("/files")
def save_file(payload: TextFile):
    with errors(), store.transaction(write=True) as db:
        fid = store.write_copy(
            db,
            payload.project,
            payload.name,
            payload.body.encode(),
            fid=payload.file_id,
            version=payload.version,
            require_text=True,
        )
        return {"id": fid}


@router.post("/files")
def import_file(
    file: UploadFile,
    project: str | None = None,
    file_id: str | None = None,
    version: int | None = None,
    folder: str = "",
):
    with errors(), store.transaction(write=True) as db:
        name = display_name(file.filename or "")
        fid = store.write_copy(
            db,
            project,
            f"{folder}/{name}" if folder else name,
            file.file.read(MAX_BYTES + 1),
            fid=file_id,
            version=version,
        )
        return {"id": fid}


@router.get("/files/{fid}")
def read_file(fid: str, version: int | None = None, download: bool = False):
    with errors(), store.transaction() as db:
        info, copy = store.read_copy(db, fid, version)
        if download:
            return Response(
                content=copy["data"],
                media_type="application/octet-stream",
                headers={
                    "Content-Disposition": content_disposition(
                        info["name"].split("/")[-1], disposition="attachment"
                    ),
                    "X-Content-Type-Options": "nosniff",
                },
            )
        history = db.execute(
            "SELECT version,created,author FROM copies WHERE file_id=? ORDER BY version DESC",
            (fid,),
        )
        return {
            **info,
            "body": copy["body"],
            "selected": copy["version"],
            "history": [dict(r) for r in history],
        }


@router.patch("/files/{fid}")
def archive_file(fid: str, payload: Archive):
    with errors(), store.transaction(write=True) as db:
        store.archive_file(db, fid, payload.version, payload.archived)
        if payload.archived:
            for job in schedule.jobs():
                if job.enabled and fid in job.owner.project_options.get("files", []):
                    schedule.toggle(db, job.owner.project_id, job.id, False)
        return {"id": fid}


@router.delete("/files/{fid}")
def remove_file(fid: str, version: int):
    with errors(), store.transaction(write=True) as db:
        info = store.check_file(db, fid, version)
        if not info["archived"]:
            raise ValueError("只能永久删除回收站中的文件。")
        if any(fid in job.owner.project_options.get("files", []) for job in schedule.jobs()):
            raise store.Conflict("仍有计划引用该文件，请先编辑计划移除引用。")
        db.execute("DELETE FROM copies WHERE file_id=?", (fid,))
        db.execute("DELETE FROM files WHERE id=?", (fid,))
        return {"ok": True}


@router.get("/items/{pid}/runs")
def runs(pid: str, before: int | None = None):
    with errors(), store.transaction() as db:
        return store.list_runs(db, pid, before)


@router.get("/items/{pid}/runs/{rid}")
def suggestion(pid: str, rid: str):
    with errors(), store.transaction() as db:
        return store.required(db, "SELECT proposal FROM runs WHERE project=? AND id=?", (pid, rid))


@router.post("/items/{pid}/run")
async def run_task(pid: str, payload: schedule.Task):
    with errors():
        status, error = await runner.run(pid, payload)
        return {"status": status, "error": error}


@router.post("/items/{pid}/plans")
def create_plan(pid: str, payload: schedule.Plan):
    with errors(), store.transaction(write=True) as db:
        return {"id": schedule.save_plan(db, pid, payload)}


@router.put("/items/{pid}/plans/{job_id}")
def update_plan(pid: str, job_id: str, payload: schedule.Plan):
    with errors(), store.transaction(write=True) as db:
        return {"id": schedule.save_plan(db, pid, payload, job_id)}


@router.post("/items/{pid}/plans/{job_id}/{action}")
async def plan_action(pid: str, job_id: str, action: Literal["pause", "resume", "cancel", "trial"]):
    with errors():
        if action == "trial":
            job = schedule.get_plan(pid, job_id)
            task = schedule.Task.model_validate(schedule.job_info(job))
            status, error = await runner.run(pid, task, job, trial=True)
            return {"status": status, "error": error}
        with store.transaction(write=True) as db:
            schedule.toggle(
                db, pid, job_id, {"pause": False, "resume": True, "cancel": None}[action]
            )
        return {"status": "ok"}
