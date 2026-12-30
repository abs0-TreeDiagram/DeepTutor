"""Run approved work on the originating conversation, with a fixed folder grant."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
import logging
import uuid

from deeptutor.core.context import CodeReviewState, TurnRuntimeContext, UnifiedContext
from deeptutor.core.stream import StreamEventType
from deeptutor.services.projects import access, schedule, store
from deeptutor.services.workspace.activity import workspace_writer
from deeptutor.services.workspace.resources import turn_resource_selection

from .service import CronJob

logger = logging.getLogger(__name__)


async def open_session(sid: str):
    from deeptutor.services.session import get_session_store
    from deeptutor.services.session.workspace_preferences import upgrade_workspace_preferences

    sessions = get_session_store()
    session = await sessions.get_session(sid)
    if session is None:
        raise KeyError(sid)
    prefs = upgrade_workspace_preferences(session.get("preferences"))
    if prefs.get("archived") or prefs.get("lifelong_state", "open") != "open":
        raise store.Conflict("该对话已归档或结束。")
    if prefs.get("workspace_mode") or prefs.get("session_kind") not in {None, "", "chat"}:
        raise store.Conflict("请在普通对话、学习主线或其分支中安排任务。")
    return sessions, session


def _current(job: CronJob) -> bool:
    try:
        latest = schedule.session_job(job.owner.session_id, job.id)
    except KeyError:
        return False
    return (
        latest.revision == job.revision
        and latest.enabled == job.enabled
        and latest.owner == job.owner
        and latest.message == job.message
        and latest.schedule == job.schedule
        and latest.state.next_run_at_ms == job.state.next_run_at_ms
    )


async def _ready(job: CronJob, *, wait=True):
    """Avoid inserting a scheduled message between a question and its answer."""
    for attempt in range(61):
        sessions, session = await open_session(job.owner.session_id)
        if not _current(job):
            raise store.Conflict("任务已暂停或更改。")
        if not session.get("active_turn_id"):
            return sessions, session
        if not wait or session.get("status") == "waiting_input" or attempt == 60:
            break
        await asyncio.sleep(1)
    raise store.Conflict("对话仍在生成或等待回答，未插入定时消息。")


@contextmanager
def _claim(job: CronJob, trial: bool):
    """Reserve one schedule slot across restarts and serialize trial runs."""
    sid, pid = job.owner.session_id, job.owner.project_id
    lease = uuid.uuid4().hex
    now = store.now_ms()
    with store.transaction(write=True) as db:
        if not _current(job) or not (trial or job.enabled):
            raise store.Conflict("任务已暂停或更改。")
        if pid:
            store.project(db, pid, writable=True)
        if db.execute(
            "SELECT 1 FROM session_plan_slots WHERE lease IS NOT NULL AND started>? "
            "AND (session=? OR (project!='' AND project=?))",
            (now - store.RUN_EXPIRY_MS, sid, pid),
        ).fetchone():
            raise store.Conflict("此对话或项目正在执行其他任务，请稍后重试。")
        due = None
        if not trial:
            due, skip = schedule.latest_slot(job, now)
            if not job.state.next_run_at_ms or due < job.state.next_run_at_ms:
                raise store.Conflict("尚未到本轮执行时间。")
            if skip:
                raise store.Conflict("距下一次排期不足设定间隔，本轮不补做。")
            if db.execute(
                "SELECT 1 FROM session_plan_slots WHERE plan=? AND due>=?", (job.id, due)
            ).fetchone():
                raise store.Conflict("本轮任务已经启动过。")
        db.execute(
            "INSERT INTO session_plan_slots VALUES(?,?,?,?,?,?) "
            "ON CONFLICT(plan) DO UPDATE SET project=excluded.project, "
            "due=COALESCE(excluded.due,due), lease=excluded.lease, started=excluded.started",
            (job.id, sid, pid, due, lease, now),
        )
    try:
        yield
    finally:
        with store.transaction(write=True) as db:
            db.execute("UPDATE session_plan_slots SET lease=NULL WHERE lease=?", (lease,))


def _local_history(sessions, sid, prefs, instruction):
    """Read only the selected path. Long-lived topics already have a path index."""
    from deeptutor.services.session import lifelong
    from deeptutor.services.session.study_records import branch, text_at

    background = ""
    with sessions._connect() as db:
        db.execute("BEGIN")
        if not db.execute(
            "SELECT 1 FROM sessions WHERE id=? AND deleted_at IS NULL", (sid,)
        ).fetchone():
            raise KeyError(sid)
        if prefs.get("lifelong_kind"):
            background = lifelong.background(sessions, sid, instruction)
            rows = db.execute(
                "SELECT m.id,m.role FROM lifelong_path p JOIN messages m ON m.id=p.message_id "
                "WHERE p.session_id=? ORDER BY p.pos DESC LIMIT 32",
                (sid,),
            ).fetchall()
            rows.reverse()
        else:
            rows = branch(db, sid, prefs.get("selected_branches"))[-32:]
        history = [
            {"role": r["role"], "content": text_at(db, sid, r["id"], limit=3000)}
            for r in rows
        ]
    return history, rows[-1]["id"] if rows else None, background


async def _history(sessions, session, job):
    from deeptutor.services.session import SQLiteSessionStore

    sid = job.owner.session_id
    prefs = session.get("preferences") or {}
    if isinstance(sessions, SQLiteSessionStore):
        return await asyncio.to_thread(_local_history, sessions, sid, prefs, job.message)
    rows = await sessions.get_messages_for_context(sid)
    return (
        [
            {"role": row["role"], "content": row["content"][:3000]}
            for row in rows[-32:]
            if row.get("role") in {"user", "assistant"} and row.get("content")
        ],
        rows[-1]["id"] if rows else None,
        "",
    )


def _selection(prefs):
    """Recheck today's model grant, including when the saved plan predates a grant change."""
    from deeptutor.multi_user.context import get_current_user
    from deeptutor.multi_user.model_access import apply_allowed_llm_selection, redacted_model_access

    selection = apply_allowed_llm_selection(prefs.get("llm_selection"))
    user = get_current_user()
    if selection or user.is_admin:
        return selection
    for item in redacted_model_access(user.id).get("llm", []):
        if item.get("available"):
            return {key: item.get(key) for key in ("profile_id", "model_id")}
    raise PermissionError("当前账号没有可用的模型。")


async def _execute(job, trial):
    from deeptutor.multi_user.tool_access import allowed_optional_tools
    from deeptutor.runtime.turn_engine import get_turn_engine
    from deeptutor.services.model_selection.runtime import (
        activate_llm_selection,
        reset_llm_selection,
    )
    from deeptutor.services.persona import get_persona_service, load_visible_for_context
    from deeptutor.services.persona.companion import companion_prompt
    from deeptutor.services.workspace import get_content_workspace_service

    sid, pid = job.owner.session_id, job.owner.project_id
    sessions, session = await _ready(job, wait=not trial)
    prefs = session.get("preferences") or {}
    selection = _selection(prefs)
    allowed = allowed_optional_tools()
    tools = prefs.get("tools")
    if allowed is not None:
        tools = [tool for tool in tools or [] if tool in allowed]
    history, parent, background = await _history(sessions, session, job)
    turn = f"cron-{job.id}-{uuid.uuid4().hex[:12]}"
    metadata = {"source": "cron", "cron_job_id": job.id, "turn_id": turn}
    runtime = TurnRuntimeContext(
        turn_id=turn,
        workspace=get_content_workspace_service().create_runtime_context(
            capability="chat", session_id=sid, turn_id=turn, workspace_id=job.owner.workspace_id
        ),
        project_grant=access.scheduled_grant(sid),
        code_review=CodeReviewState(
            scheduled_policy=job.owner.project_options.get("execution_policy", "auto"),
            still_authorized=lambda: _current(job),
        ),
    )
    context = UnifiedContext(
        session_id=sid,
        user_message=(
            "请执行学习者事先确认的定时任务，将成果和遇到的问题直接报告到当前对话。"
            "仅使用本任务获准的工具和文件，不调用提问卡片，不新增或更改任务。"
            "若缺少必要信息，请在报告中说明。\n\n" + job.message
        ),
        conversation_history=history,
        active_capability="chat",
        enabled_tools=tools,
        knowledge_bases=prefs.get("knowledge_bases") or [],
        memory_context=background,
        language=prefs.get("language") or "zh",
        runtime=runtime,
        metadata=metadata.copy(),
    )
    persona = str(prefs.get("persona") or "")
    if persona and not persona.startswith("@"):
        context.persona_context = load_visible_for_context(persona, workspace=get_persona_service())
    else:
        context.companion_context = await asyncio.to_thread(companion_prompt, persona)
    answer, error = "", ""
    token = None
    if selection:
        _, token = activate_llm_selection(selection)
    try:
        with turn_resource_selection(skills=prefs.get("skills"), mcp=prefs.get("mcp")):
            async for event in get_turn_engine().execute(context):
                if event.type == StreamEventType.RESULT and event.source == "chat":
                    answer = str((event.metadata or {}).get("response") or "")
                elif event.type == StreamEventType.ERROR:
                    error = str(event.content or "")[:500]
    finally:
        reset_llm_selection(token)
    if runtime.code_review.error:
        return "error", runtime.code_review.error
    if not answer.strip():
        return "error", error or "模型未返回可用结果。"
    _, current = await _ready(job)
    if current["updated_at"] != session["updated_at"]:
        _, parent, _ = await _history(sessions, current, job)
    with store.transaction() as db:
        if pid:
            store.project(db, pid, writable=True)
        if not _current(job):
            raise store.Conflict("任务已暂停或更改。")
    label = "试运行" if trial else "定时任务"
    await sessions.add_message(
        session_id=sid,
        role="assistant",
        content=f"**{label} · {job.name}**\n\n{answer.strip()}",
        capability="chat",
        metadata={**metadata, "project_id": pid, "trial": trial},
        parent_message_id=parent,
    )
    return "ok", None


@workspace_writer
async def execute_session_job(job: CronJob, *, trial=False) -> tuple[str, str | None]:
    try:
        with (
            _claim(job, trial),
            access.scheduled_project(
                job.owner.session_id, job.owner.project_id, valid=lambda: _current(job)
            ),
        ):
            return await asyncio.wait_for(_execute(job, trial), timeout=store.RUN_TIMEOUT)
    except store.Conflict as exc:
        return "skipped", str(exc)
    except TimeoutError:
        return "error", "定时任务执行超时。"
    except KeyError:
        return "skipped", "找不到任务指定的对话或项目。"
    except Exception:
        logger.exception("Scheduled conversation work failed for %s", job.id)
        return "error", "执行失败，请检查本次任务的模型和资料设置。"
