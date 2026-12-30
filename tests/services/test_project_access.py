"""Live conversation project selection, versioning and publication without a model."""

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.agents._shared.tool_runtime import bind_workspace_tool_runtime
from deeptutor.agents._shared.workspace_prompt import workspace_turn_note
from deeptutor.agents.chat.agentic_pipeline import AgenticChatPipeline
from deeptutor.api.routers import projects
from deeptutor.core.context import TurnRuntimeContext, UnifiedContext
from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import get_account_path_service, user_context
from deeptutor.services import sandbox
from deeptutor.services.cron import service
from deeptutor.services.projects import access, store
from deeptutor.services.projects.tool import ProjectFilesTool, _execute
from deeptutor.services.session import get_session_store, lifelong
from deeptutor.services.workspace import ContentWorkspaceService
from deeptutor.services.workspace.context import workspace_context
from deeptutor.tools.exec_tool import ExecTool


@pytest.fixture
def account(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    user = CurrentUser(
        "test-project", "tester", "admin", UserScope("admin", "test-project", tmp_path / "account")
    )
    monkeypatch.setattr("deeptutor.multi_user.paths.local_admin_user", lambda: user)
    monkeypatch.setattr(service, "_service", service.CronService(tmp_path / "cron.db"))
    with user_context(user):
        get_account_path_service().ensure_all_directories()
        sessions = get_session_store()
        sid = lifelong.graph(sessions, True)["main"]
        branch = lifelong.fork(sessions, sid, "分支")["session_id"]
        pid = projects.create(projects.NewProject(name="数学", goal="用中文整理"))["id"]
        app = FastAPI()
        app.include_router(projects.router, prefix="/api/projects")
        with TestClient(app, base_url="http://testserver/api/projects/") as client:
            yield client, sid, branch, pid


def test_session_switch_revokes_even_after_reselect(account):
    client, main, branch, pid = account

    def select(sid, project):
        return client.put("/selection", json={"session_id": sid, "project": project})

    assert select("fake", pid).status_code == 404
    assert select(main, pid).json() == {"project": pid}
    assert client.get("/selection", params={"session_id": branch}).json()["project"] == ""
    assert client.get("/selection", params={"session_id": main}).json()["project"] == pid
    grant = access.resolve(main, access.admit(main, pid))
    assert select(branch, pid).is_success
    with pytest.raises(store.Conflict):
        access.admit(main, "")
    assert select(main, "").is_success
    assert select(main, pid).is_success
    with pytest.raises(store.Conflict):
        _execute(grant, "", {"action": "write", "path": "a.md", "content": "stale"})
    assert access.selected_id(branch) == pid
    assert client.patch(f"/items/{pid}", json={"revision": 1, "archived": True}).is_success
    assert access.selected_id(main) == access.selected_id(branch) == ""
    assert select(main, pid).status_code == 409
    assert client.patch(f"/items/{pid}", json={"revision": 2, "archived": False}).is_success
    assert access.selected_id(branch) == ""
    assert client.request("DELETE", f"/items/{pid}", json={"revision": 3}).status_code == 409


def test_folder_api_and_shared_view(account):
    client, main, branch, pid = account
    data = {"project": pid, "name": "课件"}
    assert client.post("/folders", json=data).is_success
    fid = client.post(
        "/files", params={"project": pid, "folder": "课件"}, files={"file": ("a.md", b"one")}
    ).json()["id"]
    assert client.get("/files/" + fid).json()["name"] == "课件/a.md"
    assert client.post(f"/files/{fid}/move", json={"name": "b.md", "version": 1}).is_success
    assert client.request("DELETE", "/folders", json=data).is_success
    assert client.put("/files", json={"name": "公开.md", "body": "shared"}).is_success
    grant = access.resolve(branch, access.admit(branch))
    assert _execute(grant, "", {"action": "read", "path": "公开.md"})["text"] == "shared"
    with pytest.raises(KeyError):
        _execute(grant, "", {"action": "read", "path": "b.md"})
    with pytest.raises(store.Conflict):
        _execute(grant, "", {"action": "trash", "path": "公开.md", "version": 1})
    with access.scheduled_project(main, ""):
        assert access.scheduled_grant(main).project == ""


@pytest.mark.asyncio
async def test_real_registry_and_exec_copies(account, monkeypatch):
    _, sid, branch, pid = account
    grant = access.resolve(sid, access.admit(sid, pid, new=True))
    ws = ContentWorkspaceService().create_runtime_context(
        capability="chat", session_id=sid, turn_id="t1"
    )
    ctx = UnifiedContext(
        session_id=sid,
        active_capability="chat",
        runtime=TurnRuntimeContext(workspace=ws, project_grant=grant),
    )
    monkeypatch.setattr(
        "deeptutor.agents.loop.pipeline.get_llm_config", lambda: SimpleNamespace(model="unit-test")
    )
    pipeline = AgenticChatPipeline(language="zh")
    assert "project_files" in pipeline._compose_enabled_tools(ctx)
    assert "project_files" not in pipeline._compose_enabled_tools(UnifiedContext(session_id=branch))
    assert "用中文整理" in workspace_turn_note(ctx, language="zh")
    assert ws.root not in workspace_turn_note(ctx, language="zh")
    bound = bind_workspace_tool_runtime("project_files", {"_project_grant": "fake"}, ctx)
    assert bound["_project_grant"] is grant
    tool = pipeline.registry.get("project_files")
    assert isinstance(tool, ProjectFilesTool)
    assert not (await tool.execute(action="list", _project_grant={"project": pid})).success
    assert (await tool.execute(**bound, action="write", path="a.md", content="x")).success
    assert (
        await tool.execute(**bound, action="append", path="a.md", content="y", version=1)
    ).success
    assert not (
        await tool.execute(**bound, action="write", path="a.md", content="bad", version=1)
    ).success
    staged = await tool.execute(**bound, action="stage", path="a.md")
    name = json.loads(staged.content)["exec_path"]
    temp = Path(ws.output_dir) / "exec" / name
    assert temp.read_text() == "xy"
    temp.write_bytes(b"updated")
    assert (store.project_root(pid) / "a.md").read_text() == "xy"
    assert (
        await tool.execute(**bound, action="save_output", exec_path=name, path="a.md", version=2)
    ).success
    assert (store.project_root(pid) / "a.md").read_text() == "updated"
    assert not (
        await tool.execute(**bound, action="save_output", exec_path="../other", path="b")
    ).success
    assert (
        await tool.execute(**bound, action="move", path="a.md", destination="a/b.md", version=3)
    ).success
    same = await tool.execute(
        **bound, action="move", path="a/b.md", destination="a/b.md", version=4
    )
    assert json.loads(same.content) == {"path": "a/b.md", "version": 4}
    assert (await tool.execute(**bound, action="trash", path="a/b.md", version=4)).success
    assert not (store.project_root(pid) / "a/b.md").exists()
    mock = SimpleNamespace(
        isolation_level=AsyncMock(return_value=sandbox.IsolationLevel.APPLICATION)
    )
    monkeypatch.setattr(sandbox, "get_sandbox_service", lambda: mock)
    assert await pipeline._exec_allowed(ctx)
    assert await pipeline._exec_allowed(UnifiedContext())
    exec_args = bind_workspace_tool_runtime("exec", {}, ctx)
    assert all(m.host_path != ws.root for m in exec_args["_sandbox_mounts"])

    async def revoke(scope, language, code, stdin):
        assert not scope.workspace_read
        with store.transaction(write=True) as db:
            access.select(db, sid, "")
        return ""

    monkeypatch.setattr("deeptutor.services.sandbox.review._review", revoke)
    denied = await ExecTool().execute(code="print(1)", **exec_args)
    assert not denied.success and "未执行" in denied.content
    with workspace_context(ContentWorkspaceService().create_workspace("别处")["workspace_id"]):
        assert not (await tool.execute(**bound, action="list")).success


@pytest.mark.asyncio
async def test_project_python_uses_staged_copy_and_saves_output(account, monkeypatch):
    from deeptutor.services.sandbox import review
    from deeptutor.services.sandbox.backends import RestrictedSubprocessBackend

    _, sid, _, pid = account
    grant = access.resolve(sid, access.admit(sid, pid, new=True))
    ws = ContentWorkspaceService().create_runtime_context(
        capability="chat", session_id=sid, turn_id="approved"
    )
    ctx = UnifiedContext(
        session_id=sid,
        user_message="请将数据求和",
        runtime=TurnRuntimeContext(workspace=ws, project_grant=grant),
    )

    async def run(request, *, user_id):
        return await RestrictedSubprocessBackend().exec(request)

    monkeypatch.setattr(sandbox, "get_sandbox_service", lambda: SimpleNamespace(run=run))
    approvals = AsyncMock(return_value="")
    monkeypatch.setattr(review, "_review", approvals)
    tool = ProjectFilesTool()
    files = bind_workspace_tool_runtime("project_files", {}, ctx)
    assert (await tool.execute(**files, action="write", path="data.txt", content="4 5")).success
    staged = await tool.execute(**files, action="stage", path="data.txt")
    name = json.loads(staged.content)["exec_path"]
    code = (
        "from pathlib import Path\n"
        f"values = Path({name!r}).read_text().split()\n"
        "Path('sum.txt').write_text(str(sum(map(int,values))))"
    )
    result = await ExecTool().execute(code=code, **bind_workspace_tool_runtime("exec", {}, ctx))
    assert result.success, result.content
    assert (
        await tool.execute(**files, action="save_output", exec_path="sum.txt", path="result.txt")
    ).success
    approvals.assert_awaited_once()
    assert (store.project_root(pid) / "result.txt").read_text() == "9"
    assert (store.project_root(pid) / "data.txt").read_text() == "4 5"


@pytest.mark.asyncio
async def test_ordinary_first_turn_and_later_turns_pin_project(account, monkeypatch):
    from deeptutor.core.stream import StreamEvent, StreamEventType
    from deeptutor.services.session.turn_runtime import TurnRuntimeManager

    _, _, _, pid = account
    observed = []

    class Engine:
        async def handle(self, context):
            grant = context.runtime.project_grant
            observed.append(grant.project if grant else "")
            yield StreamEvent(
                type=StreamEventType.CONTENT,
                source="chat",
                stage="responding",
                content="ok",
                metadata={"call_kind": "llm_final_response"},
            )
            yield StreamEvent(type=StreamEventType.DONE, source="chat")

    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", Engine)
    monkeypatch.setattr("deeptutor.services.llm.config.get_llm_config", lambda: SimpleNamespace())
    runtime = TurnRuntimeManager(get_session_store())

    async def send(**request):
        session, turn = await runtime.start_turn({"content": "问题", "language": "zh", **request})
        events = [evt async for evt in runtime.subscribe_turn(turn["id"], after_seq=0)]
        assert observed, events
        return session["id"]

    sid = await send(config={"_selected_project": pid})
    await send(session_id=sid)
    with store.transaction(write=True) as db:
        access.select(db, sid, "")
    await send(session_id=sid, config={"_selected_project": ""})
    assert observed == [pid, pid, ""]
