"""A learner authorizes recurring work from one specific conversation."""

from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException

from deeptutor.services.cron.service import get_cron_service
from deeptutor.services.cron.session_work import execute_session_job, open_session
from deeptutor.services.projects import schedule, store

router = APIRouter(prefix="/sessions/{sid}/plans")


@contextmanager
def errors():
    try:
        yield
    except KeyError as exc:
        raise HTTPException(404, "未找到该对话、项目或任务。") from exc
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("")
async def list_plans(sid: str, draft: str = ""):
    with errors():
        await open_session(sid)
        with store.transaction() as db:
            return {
                "plans": [
                    schedule.job_info(job)
                    for job in schedule.jobs()
                    if job.owner.session_id == sid
                ],
                "draft": schedule.session_draft(db, sid, draft) if draft else None,
            }


@router.post("")
async def create_plan(sid: str, body: schedule.SessionPlan):
    with errors():
        await open_session(sid)
        with store.transaction(write=True) as db:
            return {"id": schedule.save_session_plan(db, sid, body)}


@router.put("/{job_id}")
async def edit_plan(sid: str, job_id: str, body: schedule.SessionPlan):
    with errors():
        await open_session(sid)
        with store.transaction(write=True) as db:
            return {"id": schedule.save_session_plan(db, sid, body, job_id)}


@router.post("/{job_id}/{action}")
async def plan_action(
    sid: str, job_id: str, action: Literal["pause", "resume", "cancel", "trial"]
):
    with errors():
        await open_session(sid)
        with store.transaction(write=True) as db:
            job = schedule.session_job(sid, job_id)
            if action in {"trial", "resume"} and job.owner.project_id:
                store.project(db, job.owner.project_id, writable=True)
            service = get_cron_service()
            if action == "cancel":
                service.cancel_job(job.id, owner_key=job.owner.key)
                db.execute("DELETE FROM session_plan_slots WHERE plan=?", (job.id,))
            elif action in {"pause", "resume"} and job.enabled != (action == "resume"):
                service.change_project_job(job.id, job.owner, enabled=action == "resume")
        if action == "trial":
            status, error = await execute_session_job(job, trial=True)
            return {"status": status, "error": error}
        return {"status": "ok"}
