"""Project vault, calendar plans, and run history in the authenticated workspace."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from deeptutor.api.utils.http_headers import content_disposition
from deeptutor.services.projects import runner, schedule, store
from deeptutor.services.projects.documents import MAX_BYTES, MAX_TEXT

router = APIRouter()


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
    name: str = Field(max_length=150)
    body: str = Field(max_length=MAX_TEXT)
    project: str | None = None
    file_id: str | None = None
    version: int | None = None


class Archive(BaseModel):
    version: int
    archived: bool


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
            "plans": [schedule.job_info(job) for job in schedule.jobs()],
            "archived": store.managed_scope().archived,
            "draft": schedule.get_draft(db, draft) if draft else None,
        }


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
):
    with errors(), store.transaction(write=True) as db:
        fid = store.write_copy(
            db,
            project,
            file.filename or "",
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
                        info["name"], disposition="attachment"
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
                if job.enabled and fid in job.owner.project_options["files"]:
                    schedule.toggle(db, job.owner.project_id, job.id, False)
        return {"id": fid}


@router.delete("/files/{fid}")
def remove_file(fid: str, version: int):
    with errors(), store.transaction(write=True) as db:
        info = store.check_file(db, fid, version)
        if info["kind"] != "file" or not info["archived"]:
            raise ValueError("只能永久删除已归档的自建或导入文件。")
        if any(fid in job.owner.project_options["files"] for job in schedule.jobs()):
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
