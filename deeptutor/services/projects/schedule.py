"""Conversation plans and legacy project plans share the calendar scheduler."""

from __future__ import annotations

from datetime import datetime
import json
import re
from typing import Annotated
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

from croniter import croniter
from pydantic import BaseModel, Field, StringConstraints

from deeptutor.multi_user.context import get_current_user
from deeptutor.services.cron.service import (
    CronJob,
    CronOwner,
    CronSchedule,
    compute_next_run,
    get_cron_service,
    validate_schedule,
)
from deeptutor.services.sandbox.policy import Policy
from deeptutor.services.workspace.context import current_workspace_id

from . import store


class Task(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    instruction: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)
    ]
    files: list[str] = Field(default_factory=list, max_length=12)


class Plan(Task):
    draft: str = Field(default="", max_length=32)
    source: str = Field(default="", max_length=200)
    clock: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    timezone: str = Field(default="Asia/Shanghai", max_length=100)
    weekday: int | None = Field(default=None, ge=0, le=6)
    gap_hours: int = Field(default=4, ge=0, le=23)

    def schedule(self):
        hour, minute = map(int, self.clock.split(":"))
        day = "*" if self.weekday is None else str(self.weekday)
        return CronSchedule(kind="cron", expr=f"{minute} {hour} * * {day}", tz=self.timezone)


class SessionPlan(Plan):
    project: str = Field(default="", max_length=64)
    execution_policy: Policy = "auto"


def owner(pid: str, options=None):
    user = get_current_user()
    return CronOwner(
        kind="project",
        user_id=user.id,
        is_admin=user.is_admin,
        workspace_id=current_workspace_id(),
        project_id=pid,
        project_options=options or {},
    )


def jobs(workspace_id=None):
    workspace_id = current_workspace_id() if workspace_id is None else workspace_id
    return [
        job
        for job in get_cron_service().list_jobs(owner("").key)
        if job.owner.kind == "project" and job.owner.workspace_id == workspace_id
    ]


def job_info(job):
    return {
        "id": job.id,
        "session_id": job.owner.session_id,
        "last": job.state.last_run_at_ms,
        "project": job.owner.project_id,
        "name": job.name,
        "instruction": job.message,
        **job.owner.project_options,
        "enabled": job.enabled,
        "next": job.state.next_run_at_ms,
        "error": job.state.last_error,
    }


def get_plan(pid, job_id):
    job = get_cron_service().get_job(job_id)
    if (
        not job
        or job.owner.session_id
        or job.owner.key != owner(pid).key
        or job.owner.workspace_id != current_workspace_id()
        or job.owner.project_id != pid
    ):
        raise KeyError(job_id)
    return job


def save_plan(db, pid, plan: Plan, job_id=None):
    store.project(db, pid, writable=True)
    store.authorized_files(db, pid, plan.files)
    options = plan.model_dump(exclude={"name", "instruction", "draft"})
    if plan.draft and not job_id:
        proposal = get_draft(db, plan.draft)
        if not proposal or proposal.get("project") is not None:
            raise store.Conflict("这份计划草案已经使用或过期，请从项目页重新安排。")
        options["source"] = proposal["source"]
        db.execute("UPDATE plan_drafts SET project=? WHERE id=?", (pid, plan.draft))
    fields = dict(
        name=plan.name,
        message=plan.instruction,
        schedule=plan.schedule(),
        owner=owner(pid, options),
    )
    if job_id:
        get_cron_service().change_project_job(job_id, **fields)
        return job_id
    validate_schedule(fields["schedule"])
    return get_cron_service().add_job(**fields).id


def session_job(sid: str, job_id: str) -> CronJob:
    job = get_cron_service().get_job(job_id)
    if not (
        sid
        and job
        and job.owner.key == owner("").key
        and job.owner.workspace_id == current_workspace_id()
        and job.owner.session_id == sid
    ):
        raise KeyError(job_id)
    return job


def session_draft(db, sid: str, token: str):
    item = get_draft(db, token)
    if not item or item["project"] is not None or item["source"] != f"chat:{sid}":
        raise store.Conflict("这份任务草案已使用、已过期或属于其他对话。")
    item["project"] = item.pop("suggested_project", "")
    return item


def save_session_plan(db, sid: str, plan: SessionPlan, job_id: str | None = None):
    if plan.project:
        store.project(db, plan.project, writable=True)
    if job_id:
        session_job(sid, job_id)
    if plan.draft and not job_id:
        session_draft(db, sid, plan.draft)
        # NULL means unused. A plan with no project explicitly records ''.
        db.execute("UPDATE plan_drafts SET project=? WHERE id=?", (plan.project, plan.draft))
    options = plan.model_dump(
        include={"clock", "timezone", "gap_hours", "weekday", "execution_policy"}
    )
    options.update(files=[], source=f"chat:{sid}")
    binding = owner(plan.project, options)
    binding.session_id = sid
    fields = dict(name=plan.name, message=plan.instruction, schedule=plan.schedule(), owner=binding)
    if job_id:
        get_cron_service().change_project_job(job_id, **fields)
        return job_id
    return get_cron_service().add_job(**fields).id


def toggle(db, pid, job_id, enabled):
    store.project(db, pid, writable=True)
    job = get_plan(pid, job_id)
    if enabled:
        store.authorized_files(db, pid, job.owner.project_options["files"])
    if enabled is None:
        get_cron_service().cancel_job(job.id, owner_key=job.owner.key)
    elif job.enabled != enabled:
        get_cron_service().change_project_job(job.id, job.owner, enabled=enabled)


def pause_jobs(*, pid=None, workspace_id=None):
    for job in jobs(workspace_id):
        if job.enabled and (pid is None or job.owner.project_id == pid):
            try:
                get_cron_service().change_project_job(job.id, job.owner, enabled=False)
            except KeyError:
                continue


def retire_session(sid: str, *, delete: bool = False, moved: bool = False) -> None:
    """Suspend work on archive/close. Remove it when its conversation is deleted."""
    if not sid:
        return
    service = get_cron_service()
    for job in jobs():
        if job.owner.session_id != sid:
            continue
        if delete:
            service.cancel_job(job.id, owner_key=job.owner.key)
        elif job.enabled:
            try:
                service.change_project_job(job.id, job.owner, enabled=False)
            except KeyError:
                continue
    if (delete or moved) and store.store_path().is_file():
        with store.transaction(write=True) as db:
            if delete:
                db.execute("DELETE FROM session_plan_slots WHERE session=?", (sid,))
            db.execute("DELETE FROM session_projects WHERE session_id=?", (sid,))


def cancel_jobs(*, pid: str) -> None:
    if not pid:
        raise ValueError("请指定要删除的项目。")
    for job in jobs():
        if job.owner.project_id == pid:
            get_cron_service().cancel_job(job.id, owner_key=job.owner.key)


def latest_slot(job: CronJob, now: int) -> tuple[int, bool]:
    """Only the most recent missed slot matters. Compare elapsed time across DST."""
    rule = job.schedule
    local = datetime.fromtimestamp(now / 1000, ZoneInfo(rule.tz) if rule.tz else None)
    base = local.replace(second=30, microsecond=0)
    due = int(croniter(rule.expr, base).get_prev(datetime).timestamp() * 1000)
    following = compute_next_run(rule, now)
    threshold = job.owner.project_options.get("gap_hours", 4) * 3_600_000
    skip = now - due >= 60_000 and following - now < threshold
    return due, skip


_DRAFT_TTL = 7 * 86_400_000


def get_draft(db, token):
    row = db.execute(
        "SELECT * FROM plan_drafts WHERE id=? AND created>=?",
        (token, store.now_ms() - _DRAFT_TTL),
    ).fetchone()
    if row:
        return {**json.loads(row["payload"]), "id": row["id"], "project": row["project"]}
    return None


def prepare_draft(chat: CronOwner, name: str, message: str, rule: CronSchedule) -> str:
    """Keep task details out of URLs. Only an explicit UI action can schedule work."""
    if (
        chat.kind != "chat"
        or not chat.session_id
        or chat.workspace_id != current_workspace_id()
        or chat.user_id != get_current_user().id
    ):
        raise ValueError("对话所属工作区或账号已更改。")
    if len(message) > 6000:
        raise ValueError("执行内容过长，请精简到 6000 字以内。")
    validate_schedule(rule)
    match = re.fullmatch(r"(\d{1,2}) (\d{1,2}) \* \* ([0-7*])", " ".join((rule.expr or "").split()))
    if rule.kind == "cron" and match:
        minute, hour, day = match.groups()
        clock = f"{int(hour):02d}:{int(minute):02d}"
        weekday = None if day == "*" else int(day) % 7
    elif rule.kind == "every" and rule.every_seconds in {86400, 604800}:
        instant = datetime.now().astimezone()
        clock = instant.strftime("%H:%M")
        weekday = None if rule.every_seconds == 86400 else instant.isoweekday() % 7
    else:
        raise ValueError("定时任务支持每天或每周一次，请使用固定时间，如 0 9 * * 1。")
    from deeptutor.services.projects.access import selected_id

    token = store.new_id()
    draft = {
        "instruction": message,
        "name": (name or message)[:100],
        "clock": clock,
        "timezone": rule.tz or "",
        "weekday": weekday,
        "source": "chat:" + chat.session_id if chat.session_id else "",
        "suggested_project": selected_id(chat.session_id),
    }
    with store.transaction(write=True) as db:
        now = store.now_ms()
        db.execute("DELETE FROM plan_drafts WHERE created<?", (now - _DRAFT_TTL,))
        db.execute(
            "INSERT INTO plan_drafts(id,payload,created) VALUES(?,?,?)",
            (token, json.dumps(draft, ensure_ascii=False), now),
        )
    return (
        "/chat/"
        + quote(chat.session_id, safe="")
        + "?"
        + urlencode({"plan": "1", "draft": token, "dt_workspace": chat.workspace_id})
    )
