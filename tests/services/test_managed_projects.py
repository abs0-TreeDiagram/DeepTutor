"""Real isolated stores and scheduler. No provider calls."""

import asyncio
from datetime import datetime
from io import BytesIO
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import projects as api
from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import get_account_path_service, user_context
from deeptutor.services.cron import service as cron
from deeptutor.services.projects import runner, schedule, store
from deeptutor.services.workspace import ContentWorkspaceService
from deeptutor.services.workspace.context import workspace_context


@pytest.fixture
def account(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    user = CurrentUser(
        "unit-project", "tester", "admin", UserScope("admin", "unit-project", tmp_path / "account")
    )
    service = cron.CronService(tmp_path / "cron.db", on_job=runner.execute_project_job)
    monkeypatch.setattr(cron, "_service", service)
    with user_context(user):
        get_account_path_service().ensure_all_directories()
        yield ContentWorkspaceService()


def plan(**opts):
    return schedule.Plan(name="校对", instruction="按课件核对推导", clock="09:00", **opts)


def test_workspace_isolation_external_and_archive(account, tmp_path):
    a = account.create_workspace("课程")["workspace_id"]
    host = tmp_path / "existing"
    host.mkdir()
    b = account.create_workspace("外部", path=str(host))["workspace_id"]
    with workspace_context(a):
        pid = api.create(api.NewProject(name="整理", plan=plan()))["id"]
        assert api.overview()["plans"][0]["enabled"]
    with workspace_context(b), pytest.raises(HTTPException, match="工作区"):
        api.overview()
    assert not (host / ".deeptutor" / "data" / "projects").exists()
    assert not api.overview()["plans"]
    account.update_workspace(a, archived=True)
    with workspace_context(a):
        assert api.overview()["archived"]
        assert not api.overview()["plans"][0]["enabled"]
        with pytest.raises(HTTPException):
            api.create_plan(pid, plan())
    account.update_workspace(a, archived=False)
    with workspace_context(a):
        assert not api.overview()["plans"][0]["enabled"]


def test_project_proposal_binds_to_one_workspace_and_consumes_once(account):
    from deeptutor.tools.cron_tool import run_cron_action

    app = FastAPI()
    app.include_router(api.router, prefix="/api/projects")
    client = TestClient(app)
    wid = account.create_workspace("主线项目")["workspace_id"]
    args = {
        "action": "schedule",
        "message": "核对每周的最新课件",
        "cron_expr": "30 8 * * 1",
        "tz": "Asia/Shanghai",
        "name": "课件检查",
        "_cron_owner": {
            "kind": "chat",
            "session_id": "main",
            "workspace_id": wid,
            "user_id": "unit-project",
        },
    }
    with workspace_context(wid):
        response = run_cron_action(args)
        assert response.ok
        assert not schedule.jobs()
        url = response.meta["project_draft"]
        query = parse_qs(urlsplit(url).query)
        assert "课件" not in url and "task" not in query
        assert query["dt_workspace"] == [wid]
        token = query["draft"][0]
    assert not api.overview(token)["draft"]
    with workspace_context(wid):
        draft = client.get("/api/projects", params={"draft": token}).json()["draft"]
        assert draft["source"] == "chat:main"
        assert draft["weekday"] == 1 and draft["clock"] == "08:30"
        payload = {"name": draft["name"], "plan": {**draft, "draft": token}}
        created = client.post("/api/projects", json=payload)
        assert created.status_code == 200
        assert len(schedule.jobs()) == 1
        assert client.post("/api/projects", json=payload).status_code == 409
        assert len(api.overview()["projects"]) == 1
        assert api.overview(token)["draft"]["project"] == created.json()["id"]
        reminder = run_cron_action({**args, "delivery": "reminder"})
        assert reminder.ok and "job_id" in reminder.meta
        assert len(schedule.jobs()) == 1


@pytest.mark.asyncio
async def test_queued_project_rechecks_gap_without_delaying_reminder(account, monkeypatch):
    now = ms("2026-10-01T06:00")
    monkeypatch.setattr(cron, "_now_ms", lambda: now)
    monkeypatch.setattr(store, "now_ms", lambda: now)
    pid = api.create(api.NewProject(name="整理", plan=plan()))["id"]
    api.create_plan(pid, plan())
    other = api.create(api.NewProject(name="另一项目", plan=plan()))["id"]
    service = cron.get_cron_service()
    service.add_job(
        name="remind",
        message="test",
        owner=cron.CronOwner(kind="chat"),
        schedule=cron.CronSchedule(kind="cron", expr="0 10 * * *", tz="Asia/Shanghai"),
    )
    entered, other_done, notified, release = (asyncio.Event() for _ in range(4))
    calls = []

    async def generate(ctx):
        calls.append(ctx["project"])
        if ctx["project"] == "整理":
            entered.set()
            await release.wait()
        return {"summary": "已核对"}

    async def dispatch(job):
        if job.owner.kind == "chat":
            notified.set()
            return "ok", None
        result = await runner.execute_project_job(job)
        if job.owner.project_id == other:
            other_done.set()
        return result

    monkeypatch.setattr(runner, "generate", generate)
    service.on_job = dispatch
    now = ms("2026-10-02T05:00")
    await service.start()
    try:
        await asyncio.wait_for(
            asyncio.gather(entered.wait(), other_done.wait(), notified.wait()), 8
        )
        assert calls.count("整理") == 1
        now = ms("2026-10-02T05:01")
        release.set()
        for _ in range(150):
            if len(api.runs(pid)) == 2:
                break
            await asyncio.sleep(0.05)
        assert [r["status"] for r in api.runs(pid)] == ["skipped", "ok"]
        assert calls.count("整理") == 1
    finally:
        await service.stop()


def test_gap_uses_actual_time_across_spring_dst(account):
    api.create(api.NewProject(name="课程", plan=plan(timezone="Europe/Berlin")))
    job = schedule.jobs()[0]
    # 01:30 local is only 6.5 hours before 09:00 on this spring-forward day.
    job.owner.project_options["gap_hours"] = 7
    before = int(datetime.fromisoformat("2026-03-29T01:30+01:00").timestamp() * 1000)
    assert schedule.latest_slot(job, before)[1]


def test_revision_excerpt_keeps_changes_beyond_the_first_chapter(account):
    prefix = "背景" * 50000
    suffix = "附录" * 10000
    old = prefix + "旧定义" + suffix
    fid = api.save_file(api.TextFile(name="课件.md", body=old))["id"]
    api.save_file(
        api.TextFile(name="课件.md", file_id=fid, version=1, body=prefix + "修订后的定义" + suffix)
    )
    with store.transaction() as db:
        material = runner._excerpt(db, store.file_info(db, fid), 2400, prior=1)
    assert material["excerpt"] and "修订后的定义" in material["text"]
    assert len(material["text"]) <= 2400
    assert "旧定义" not in material["text"]


@pytest.mark.asyncio
async def test_stranded_manual_job_can_resume_after_restart(account, monkeypatch):
    pid = api.create(api.NewProject(name="课程"))["id"]
    task = schedule.Task(name="核对", instruction="请核对")
    claim = runner._claim(pid, task, None, False)
    now = store.now_ms()
    monkeypatch.setattr(store, "now_ms", lambda: now + store.RUN_EXPIRY_MS + 1)
    assert api.runs(pid)[0]["status"] == "error"

    async def generate(_):
        return {"summary": "重试完成"}

    monkeypatch.setattr(runner, "generate", generate)
    assert (await api.run_task(pid, task))["status"] == "ok"
    assert runner._commit(claim, None, {"summary": "旧执行迟到"})[0] == "skipped"


@pytest.mark.asyncio
async def test_scheduler_restores_workspace_and_uses_default_model(account, monkeypatch):
    from deeptutor.multi_user import paths
    from deeptutor.multi_user.context import get_current_user
    from deeptutor.services.cron.executor import execute_job
    from deeptutor.services.llm import factory
    from deeptutor.services.workspace.context import current_workspace_id

    user = get_current_user()
    monkeypatch.setattr(paths, "local_admin_user", lambda: user)
    wid = account.create_workspace("资料")["workspace_id"]
    with workspace_context(wid):
        monkeypatch.setattr(cron, "_now_ms", lambda: ms("2026-12-01T08:00"))
        pid = api.create(api.NewProject(name="项目", plan=plan()))["id"]
        job = schedule.jobs()[0]
    calls = []

    async def complete(prompt, **kwargs):
        calls.append((current_workspace_id(), prompt, kwargs["system_prompt"]))
        return '{"summary":"测试已完成","draft":"成果"}'

    monkeypatch.setattr(factory, "complete", complete)
    monkeypatch.setattr(store, "now_ms", lambda: ms("2026-12-02T11:00"))
    assert (await execute_job(job))[0] == "ok"
    assert calls and calls[0][0] == wid
    assert not api.overview()["projects"]
    with workspace_context(wid):
        assert api.runs(pid)[0]["status"] == "ok"
    account.update_workspace(wid, archived=True)
    assert (await execute_job(job))[0] == "skipped"
    assert len(calls) == 1


def test_revision_import_and_attachment_scope(account):
    p1 = api.create(api.NewProject(name="甲"))["id"]
    p2 = api.create(api.NewProject(name="乙"))["id"]
    fid = api.import_file(UploadFile(BytesIO(b"old"), filename="file.md"), p1)["id"]
    api.save_file(api.TextFile(project=p1, name="file.md", body="new", file_id=fid, version=1))
    assert api.read_file(fid, 1, download=True).body == b"old"
    assert api.read_file(fid)["body"] == "new"
    with pytest.raises(HTTPException) as e:
        api.save_file(api.TextFile(project=p1, name="x", body="stale", file_id=fid, version=1))
    assert e.value.status_code == 409
    with pytest.raises(HTTPException, match="材料"):
        api.create_plan(p2, plan(files=[fid]))
    with pytest.raises(HTTPException, match="文件名"):
        api.save_file(api.TextFile(name="../bad.md", body="x"))
    shared = api.save_file(api.TextFile(name="shared.md", body="common"))["id"]
    for pid in (p1, p2):
        api.create_plan(pid, plan(files=[shared]))
    api.archive_file(shared, api.Archive(version=1, archived=True))
    assert all(not j["enabled"] for j in api.overview()["plans"])
    with pytest.raises(HTTPException, match="引用"):
        api.remove_file(shared, 1)


def ms(local):
    return int(
        datetime.fromisoformat(local).replace(tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000
    )


@pytest.mark.parametrize(
    ("actual", "due", "skip"),
    [
        ("2026-10-04T12:00", "2026-10-04T09:00", False),
        ("2026-10-05T05:00", "2026-10-04T09:00", False),
        ("2026-10-05T05:01", "2026-10-04T09:00", True),
        ("2026-10-05T09:00", "2026-10-05T09:00", False),
    ],
)
@pytest.mark.asyncio
async def test_recover_one_slot_and_deduplicate(account, monkeypatch, actual, due, skip):
    monkeypatch.setattr(cron, "_now_ms", lambda: ms("2026-10-01T06:00"))
    pid = api.create(api.NewProject(name="整理", plan=plan()))["id"]
    job = schedule.jobs()[0]
    now = ms(actual)
    monkeypatch.setattr(cron, "_now_ms", lambda: now)
    monkeypatch.setattr(store, "now_ms", lambda: now)
    calls = []

    async def generate(ctx):
        calls.append(ctx)
        return {"summary": "不需要修订。"}

    monkeypatch.setattr(runner, "generate", generate)
    assert schedule.latest_slot(job, now) == (ms(due), skip)
    await cron.get_cron_service()._tick()
    assert schedule.jobs()[0].state.next_run_at_ms == ms(due) + 86_400_000
    assert len(api.runs(pid)) == 1
    assert api.runs(pid)[0]["status"] == ("skipped" if skip else "ok")
    assert len(calls) == int(not skip)
    # Simulate a crash after saving the project result but before advancing the clock.
    cron.get_cron_service().repository.change(
        job.id, lambda raw: {**raw, "state": {"next_run_at_ms": ms(due)}}
    )
    await cron.get_cron_service()._tick()
    assert len(api.runs(pid)) == 1
    assert len(calls) == int(not skip)


@pytest.mark.asyncio
async def test_material_tracking_reuse_and_calendar_controls(account, monkeypatch):
    fid = api.save_file(api.TextFile(name="材料.md", body="原始材料"))["id"]
    pid = api.create(api.NewProject(name="课程", source="main", plan=plan(files=[fid])))["id"]
    job = schedule.jobs()[0]
    calls = []

    async def generate(ctx):
        calls.append(ctx)
        assert ctx["materials"][0]["text"] == "原始材料"
        return {"summary": "校对完毕", "questions": "范围？", "draft": f"修订稿{len(calls)}"}

    monkeypatch.setattr(runner, "generate", generate)
    for _ in range(2):
        assert (await api.plan_action(pid, job.id, "trial"))["status"] == "ok"
    assert "校对完毕" in calls[1]["tracking"]["text"]
    assert calls[1]["draft"]["text"] == "修订稿1"
    assert calls[1]["materials"][0]["prior_version"] == 1
    assert api.read_file(api.runs(pid)[0]["draft"], 2)["body"] == "修订稿2"
    await api.plan_action(pid, job.id, "pause")
    api.update_plan(pid, job.id, plan(weekday=1))
    assert not schedule.jobs()[0].enabled
    await api.plan_action(pid, job.id, "resume")
    assert schedule.jobs()[0].state.next_run_at_ms
    api.update(pid, api.EditProject(archived=True, revision=1))
    api.update(pid, api.EditProject(archived=False, revision=2))
    assert not schedule.jobs()[0].enabled
    await api.plan_action(pid, job.id, "cancel")
    assert not schedule.jobs()
    assert len(api.runs(pid)) == 2


@pytest.mark.asyncio
async def test_concurrent_change_preserves_both_and_archive_blocks_commit(account, monkeypatch):
    pid = api.create(api.NewProject(name="整理"))["id"]
    tracking = api.overview()["files"][0]["id"]
    task = schedule.Task(name="修订", instruction="生成草稿")

    async def conflict(_):
        with pytest.raises(HTTPException, match="正在执行"):
            await api.run_task(pid, task)
        api.save_file(
            api.TextFile(name="追踪.md", file_id=tracking, project=pid, version=1, body="用户修订")
        )
        return {"summary": "校对完成", "draft": "模型的建议"}

    monkeypatch.setattr(runner, "generate", conflict)
    assert (await api.run_task(pid, task))["status"] == "skipped"
    assert "模型的建议" in api.suggestion(pid, api.runs(pid)[0]["id"])["proposal"]
    assert api.read_file(tracking)["body"] == "用户修订"

    async def archive(_):
        api.update(pid, api.EditProject(archived=True, revision=1))
        return {"summary": "不应保存", "draft": "禁止写回"}

    monkeypatch.setattr(runner, "generate", archive)
    assert (await api.run_task(pid, task))["status"] == "skipped"
    assert len(api.overview()["files"]) == 1
    assert api.read_file(tracking)["body"] == "用户修订"
