"""Exercise scheduled conversation turns against isolated stores, without a provider."""

from dataclasses import asdict
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import lifelong as lifelong_routes
from deeptutor.api.routers import projects
from deeptutor.api.routers import sessions as session_routes
from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import get_account_path_service, user_context
from deeptutor.runtime import turn_engine
from deeptutor.services.calendar.layers import read_layers
from deeptutor.services.cron import executor, service
from deeptutor.services.memory.learning_turns import pairs
from deeptutor.services.projects import access, schedule, store, tool
from deeptutor.services.session import get_session_store, lifelong
from deeptutor.services.workspace import ContentWorkspaceService
from deeptutor.services.workspace.context import workspace_context
from deeptutor.tools.cron_tool import run_cron_action


@pytest.fixture
def state(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    user = CurrentUser(
        "test-user", "tester", "admin", UserScope("admin", "test-user", tmp_path / "account")
    )
    monkeypatch.setattr("deeptutor.multi_user.paths.local_admin_user", lambda: user)
    cron = service.CronService(tmp_path / "cron.db", on_job=executor.execute_job)
    monkeypatch.setattr(service, "_service", cron)
    with user_context(user):
        get_account_path_service().ensure_all_directories()
        sessions = get_session_store()
        sid = lifelong.graph(sessions, True)["main"]
        branch = lifelong.fork(sessions, sid, "晨读")["session_id"]
        app = FastAPI()
        app.include_router(projects.router, prefix="/api/projects")
        with TestClient(app) as client:
            yield client, sessions, sid, branch, cron


def path(sid):
    return f"/api/projects/sessions/{sid}/plans"


def body(pid=""):
    return {"name": "晨读", "instruction": "选一篇文章。", "clock": "08:00", "project": pid}


def result():
    return StreamEvent(
        type=StreamEventType.RESULT, source="chat", metadata={"response": "今日选文已完成。"}
    )


def test_schedule_owns_policy_and_reports_denials(state, monkeypatch):
    from deeptutor.services.sandbox import policy
    from deeptutor.services.sandbox.review import ReviewScope

    client, _, _, sid, cron = state
    policy.save("full", sid)
    assert client.post(path(sid), json={**body(), "execution_policy": "inherit"}).status_code == 422
    job_id = client.post(path(sid), json=body()).json()["id"]
    assert cron.get_job(job_id).owner.project_options["execution_policy"] == "auto"
    observed = []

    class Engine:
        async def execute(self, ctx):
            observed.append(ReviewScope.from_context(ctx).check())
            ctx.runtime.code_review.error = "代码审批未通过。"
            yield result()

    monkeypatch.setattr(turn_engine, "get_turn_engine", Engine)
    endpoint = f"{path(sid)}/{job_id}"
    assert client.post(endpoint + "/trial").json() == {
        "status": "error",
        "error": "代码审批未通过。",
    }
    assert observed == ["auto"]
    assert client.put(endpoint, json={**body(), "execution_policy": "full"}).is_success
    policy.save("deny", sid)
    assert client.get(path(sid)).json()["plans"][0]["execution_policy"] == "full"
    client.post(endpoint + "/trial")
    assert observed == ["auto", "full"]


def test_scope_draft_and_controls(state):
    client, _, main, branch, cron = state
    pid = projects.create(projects.NewProject(name="英语"))["id"]
    with store.transaction(write=True) as db:
        access.select(db, branch, pid)
    owner = {"kind": "chat", "user_id": "test-user", "session_id": branch}
    draft = run_cron_action(
        {
            "_cron_owner": owner,
            "action": "schedule",
            "message": "选文章",
            "cron_expr": "0 8 * * *",
        }
    )
    link = urlsplit(draft.meta["project_draft"])
    assert link.path == f"/chat/{branch}"
    token = parse_qs(link.query)["draft"][0]
    assert not schedule.jobs()
    assert client.get(path(main), params={"draft": token}).status_code == 409
    proposal = client.get(path(branch), params={"draft": token}).json()["draft"]
    assert proposal["project"] == pid
    payload = {**body(), "draft": token}
    job_id = client.post(path(branch), json=payload).json()["id"]
    assert client.post(path(branch), json=payload).status_code == 409
    assert not cron.get_job(job_id).owner.project_id
    now = datetime.now(ZoneInfo("Asia/Shanghai"))
    calendar = read_layers("", now, now + timedelta(days=1, minutes=1), "Asia/Shanghai")
    assert calendar.automations[0].session_plan
    assert calendar.automations[0].session_id == branch
    assert client.get(path(main)).json() == {"plans": [], "draft": None}
    assert client.put(path(main) + f"/{job_id}", json=body(pid)).status_code == 404
    assert client.post(path(main) + f"/{job_id}/cancel").status_code == 404
    assert not run_cron_action(
        {"_cron_owner": {**owner, "session_id": main}, "action": "cancel", "job_id": job_id}
    ).ok
    assert job_id in run_cron_action({"_cron_owner": owner, "action": "list"}).text
    assert client.put(path(branch) + f"/{job_id}", json=body(pid)).status_code == 200
    assert cron.get_job(job_id).owner.project_id == pid
    assert not projects.overview()["plans"]
    assert client.post(f"/api/projects/items/{pid}/plans/{job_id}/cancel").status_code == 404
    for action in ("pause", "resume"):
        assert client.post(path(branch) + f"/{job_id}/{action}").status_code == 200
        assert cron.get_job(job_id).enabled == (action == "resume")
    projects.update(pid, projects.EditProject(revision=1, archived=True))
    assert not cron.get_job(job_id).enabled
    assert client.post(path(branch) + f"/{job_id}/resume").status_code == 409
    projects.delete_project(pid, projects.Revision(revision=2))
    assert not cron.get_job(job_id)


@pytest.mark.asyncio
async def test_runs_on_bound_branch_and_folder_only(state, monkeypatch):
    client, sessions, main, branch, _ = state
    pid = projects.create(projects.NewProject(name="英语"))["id"]
    other = projects.create(projects.NewProject(name="数学"))["id"]
    await sessions.add_message(branch, "user", "我的第一篇选文")
    await sessions.add_message(branch, "assistant", "已记录")
    job_id = client.post(path(branch), json=body(pid)).json()["id"]
    with store.transaction(write=True) as db:
        access.select(db, branch, other)
    seen = []

    class Engine:
        async def execute(self, ctx):
            seen.append(ctx)
            grant = ctx.runtime.project_grant
            tool._execute(grant, "", {"action": "write", "path": "day.md", "content": "A"})
            yield result()

    monkeypatch.setattr(turn_engine, "get_turn_engine", Engine)
    response = client.post(path(branch) + f"/{job_id}/trial")
    assert response.json()["status"] == "ok", response.text
    assert len(seen) == 1
    ctx = seen[0]
    assert ctx.session_id == branch
    assert ctx.runtime.project_grant.project == pid
    assert ctx.runtime.code_review.scheduled_policy == "auto"
    assert ctx.metadata["cron_job_id"] == job_id
    assert ctx.conversation_history[0]["content"] == "我的第一篇选文"
    with store.transaction() as db:
        assert store.read_path(db, pid, "day.md")[1]["body"] == "A"
        with pytest.raises(KeyError):
            store.read_path(db, other, "day.md")
    assert access.selected_id(branch) == other
    messages = await sessions.get_messages(branch)
    assert [message["role"] for message in messages] == ["user", "assistant", "assistant"]
    assert messages[-1]["metadata"]["source"] == "cron"
    assert not await sessions.get_messages(main)
    with sessions._connect() as db:
        assert len(list(pairs(db, branch, {"lifelong_kind": "branch"}))) == 1


@pytest.mark.asyncio
async def test_inflight_revoke_and_projectless_work(state, monkeypatch):
    client, sessions, main, _, cron = state
    pid = projects.create(projects.NewProject(name="教材"))["id"]
    job_id = client.post(path(main), json=body(pid)).json()["id"]
    checks = []

    class Engine:
        async def execute(self, ctx):
            grant = ctx.runtime.project_grant
            if grant:
                schedule.pause_jobs(pid=pid)
                with pytest.raises(store.Conflict):
                    grant.check(None)
            checks.append(bool(grant))
            yield result()

    monkeypatch.setattr(turn_engine, "get_turn_engine", Engine)
    trial = path(main) + f"/{job_id}/trial"
    assert client.post(trial).json()["status"] == "skipped"
    assert not await sessions.get_messages(main)
    assert not cron.get_job(job_id).enabled
    assert client.put(path(main) + f"/{job_id}", json=body()).status_code == 200
    with store.transaction(write=True) as db:
        access.select(db, main, pid)
    assert client.post(trial).json()["status"] == "ok"
    assert checks == [True, False]
    assert client.post(path(main) + f"/{job_id}/cancel").status_code == 200
    assert not cron.get_job(job_id)


@pytest.mark.asyncio
async def test_scheduled_ordinary_chat_runs_once_and_respects_workspace(state, monkeypatch):
    client, _, main, _, cron = state
    wid = ContentWorkspaceService().create_workspace("课程")["workspace_id"]
    with workspace_context(wid):
        assert client.post(path(main), json=body()).status_code == 404
        sessions = get_session_store()
        sid = (await sessions.create_session("学习计划"))["id"]
        base = await sessions.add_message(sid, "user", "第一天")
        selected = await sessions.add_message(sid, "assistant", "第一版")
        await sessions.add_message(sid, "assistant", "另一个版本", parent_message_id=base)
        await sessions.update_session_preferences(sid, {"selected_branches": {str(base): selected}})
        job_id = client.post(path(sid), json=body()).json()["id"]
    assert client.get(path(sid)).status_code == 404
    job = cron.get_job(job_id)
    now = int(datetime(2026, 12, 12, 9, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000)
    job.state.next_run_at_ms = now - 4 * 86400_000
    cron.repository.upsert(asdict(job))
    monkeypatch.setattr(store, "now_ms", lambda: now)
    calls = []

    class Engine:
        async def execute(self, ctx):
            calls.append(ctx)
            yield result()

    monkeypatch.setattr(turn_engine, "get_turn_engine", Engine)
    assert (await executor.execute_job(job))[0] == "ok"
    assert (await executor.execute_job(job))[0] == "skipped"
    assert len(calls) == 1
    assert [m["content"] for m in calls[0].conversation_history] == ["第一天", "第一版"]
    with workspace_context(wid):
        messages = await sessions.get_messages(sid)
        assert messages[-1]["parent_message_id"] == selected
        await session_routes.update_session_organization(
            sid, session_routes.SessionOrganizationRequest(archived=True)
        )
        assert not cron.get_job(job_id).enabled
        assert client.post(path(sid), json=body()).status_code == 409
        schedule.retire_session(sid, delete=True)
        assert not cron.get_job(job_id)


@pytest.mark.asyncio
async def test_close_branch_pauses_only_its_plans(state):
    client, _, main, branch, cron = state
    main_job = client.post(path(main), json=body()).json()["id"]
    branch_job = client.post(path(branch), json=body()).json()["id"]
    await lifelong_routes.close(branch, lifelong_routes.Close(expected=None, state="abandoned"))
    assert not cron.get_job(branch_job).enabled
    assert cron.get_job(main_job).enabled
    assert client.post(path(branch) + f"/{branch_job}/trial").status_code == 409
    assert client.post(path(branch), json=body()).status_code == 409


@pytest.mark.asyncio
async def test_failed_run_and_too_late_recovery_have_no_chat_effect(state, monkeypatch):
    client, sessions, _, branch, cron = state
    job_id = client.post(path(branch), json=body()).json()["id"]
    job = cron.get_job(job_id)
    now = int(datetime(2026, 12, 12, 7, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000)
    job.state.next_run_at_ms = now - 4 * 86_400_000
    cron.repository.upsert(asdict(job))
    monkeypatch.setattr(store, "now_ms", lambda: now)
    calls = []

    class Engine:
        async def execute(self, ctx):
            calls.append(ctx)
            yield StreamEvent(type=StreamEventType.ERROR, source="chat", content="生成失败")

    monkeypatch.setattr(turn_engine, "get_turn_engine", Engine)
    status, reason = await executor.execute_job(job)
    assert status == "skipped" and "不补做" in reason
    assert not calls
    response = client.post(path(branch) + f"/{job_id}/trial")
    assert response.json() == {"status": "error", "error": "生成失败"}
    assert len(calls) == 1
    assert not await sessions.get_messages(branch)


@pytest.mark.asyncio
async def test_resuming_does_not_reauthorize_an_earlier_run(state):
    client, sessions, main, _, cron = state
    pid = projects.create(projects.NewProject(name="晨读"))["id"]
    job_id = client.post(path(main), json=body(pid)).json()["id"]
    original = cron.get_job(job_id)
    for action in ("pause", "resume"):
        assert client.post(path(main) + f"/{job_id}/{action}").status_code == 200
    assert cron.get_job(job_id).enabled
    assert (await executor.execute_job(original))[0] == "skipped"
    await sessions.create_turn(main, "chat")
    response = client.post(path(main) + f"/{job_id}/trial").json()
    assert response["status"] == "skipped" and "生成" in response["error"]
    assert not await sessions.get_messages(main)
