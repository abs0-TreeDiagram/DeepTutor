"""Code review runs before any source or stdin is written, using isolated local data."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.agents._shared.tool_runtime import bind_workspace_tool_runtime
from deeptutor.agents.chat.agentic_pipeline import AgenticChatPipeline
from deeptutor.api.routers import execution_policy
from deeptutor.core.context import UnifiedContext
from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import get_account_path_service, user_context
from deeptutor.services import sandbox
from deeptutor.services.model_selection import tasks
from deeptutor.services.sandbox import policy, review
from deeptutor.services.session import get_session_store, lifelong
from deeptutor.services.workspace import ContentWorkspaceService
from deeptutor.services.workspace.context import workspace_context
from deeptutor.tools.exec_tool import ExecTool


@pytest.fixture
def account(tmp_path, monkeypatch):
    user = CurrentUser("learner", "tester", "admin", UserScope("admin", "learner", tmp_path))
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    with user_context(user):
        get_account_path_service().ensure_all_directories()
        catalog = SimpleNamespace(load=lambda: {"services": {"task": {"mode": "inherit"}}})
        monkeypatch.setattr(tasks, "get_model_catalog_service", lambda: catalog)
        reviewer = AsyncMock(return_value='{"decision":"allow"}')
        monkeypatch.setattr("deeptutor.services.llm.complete", reviewer)
        engine = SimpleNamespace(
            run=AsyncMock(return_value=sandbox.ExecResult(stdout="ok")),
            isolation_level=AsyncMock(return_value=sandbox.IsolationLevel.APPLICATION),
        )
        monkeypatch.setattr(sandbox, "get_sandbox_service", lambda: engine)
        yield reviewer, engine


def test_private_scoped_settings_and_reset(account, tmp_path):
    sessions = get_session_store()
    main = lifelong.graph(sessions, True)["main"]
    branch = lifelong.fork(sessions, main, "分支")["session_id"]
    app = FastAPI()
    app.include_router(execution_policy.router, prefix="/api/execution-policy")
    with TestClient(app) as client:
        root = "/api/execution-policy"
        url = f"{root}/session/{main}"
        assert client.get(root).json() == {"policy": "auto"}
        assert not policy._path().exists()
        assert client.put(root, json={"policy": "deny"}).is_success
        assert client.put(root, json={"policy": "inherit"}).status_code == 422
        assert client.put(f"{root}/session/missing", json={"policy": "full"}).status_code == 404
        assert client.put(url, json={"policy": "full"}).json() == {
            "policy": "full",
            "default_policy": "deny",
        }
        assert client.get(url).json()["policy"] == "full"
        assert policy.effective(main) == "full"
        assert policy.effective(branch) == "deny"
        with workspace_context(
            ContentWorkspaceService().create_workspace("第二工作区")["workspace_id"]
        ):
            assert policy.effective(main) == "deny"
        with user_context(
            CurrentUser("other", "other", "admin", UserScope("admin", "other", tmp_path / "other"))
        ):
            assert policy.effective(main) == "auto"
        assert client.put(url, json={"policy": "inherit"}).json()["policy"] == "inherit"
        assert policy.effective(main) == "deny"


def _args(context, tmp_path):
    return bind_workspace_tool_runtime(
        "exec", {"_execution_scope": {"policy": "full"}}, context, fallback_task_dir=tmp_path
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("language", ["python", "cpp", "c", "shell"])
async def test_approval_covers_exact_request_only(account, tmp_path, language):
    reviewer, engine = account
    context = UnifiedContext(
        session_id="abc", user_message="请做计算", conversation_history=[{"content": "PRIVATE"}]
    )
    context.config_overrides["execution_policy"] = "full"
    args = _args(context, tmp_path)
    reviewer.side_effect = ['{"decision":"outside"}', '{"decision":"allow"}']
    code = "echo ok" if language == "shell" else "print(1)"
    tool = ExecTool()
    first = await tool.execute(**args, code=code, language=language, stdin="输入")
    assert not first.success and "授权范围" in first.content
    engine.run.assert_not_awaited()
    assert not list(tmp_path.rglob("stdin.txt"))
    prompt = json.loads(reviewer.await_args.kwargs["prompt"])
    assert prompt == {
        "request": "请做计算",
        "workspace_read": False,
        "language": language,
        "code": code,
        "stdin": "输入",
    }
    assert (await tool.execute(**args, code=code, language=language)).success
    assert not context.runtime.code_review.error
    assert reviewer.await_count == 2
    engine.run.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "reply",
    [
        TimeoutError(),
        RuntimeError(),
        "yes",
        "{}",
        '{"decision":"allow","other":true}',
        '{"decision":"outside","decision":"allow"}',
        '{"decision":"allow"} trailing',
        None,
    ],
)
async def test_denies_ambiguous_responses_and_caps_retries(account, tmp_path, reply):
    reviewer, engine = account
    reviewer.side_effect = [reply, reply]
    args = _args(UnifiedContext(), tmp_path)
    for _ in range(3):
        assert not (await ExecTool().execute(**args, code="print(1)")).success
    assert reviewer.await_count == 2
    engine.run.assert_not_awaited()


@pytest.mark.asyncio
async def test_full_skips_model_but_keeps_command_and_user_checks(account, tmp_path, monkeypatch):
    reviewer, engine = account
    context = UnifiedContext(session_id="chat")
    pipeline = AgenticChatPipeline.__new__(AgenticChatPipeline)
    args = _args(context, tmp_path)
    policy.save("deny")
    assert not await pipeline._exec_allowed(context)
    assert not (await ExecTool().execute(**args, code="print(0)")).success
    policy.save("full", "chat")
    assert await pipeline._exec_allowed(context)
    assert not (await ExecTool().execute(**args, language="shell", code="shutdown")).success
    assert (await ExecTool().execute(**args, code="print(1)")).success
    monkeypatch.setattr("deeptutor.multi_user.tool_access.exec_override", lambda: False)
    assert not (await ExecTool().execute(**args, code="print(2)")).success
    reviewer.assert_not_awaited()
    engine.run.assert_awaited_once()


@pytest.mark.asyncio
async def test_changed_permission_during_review_denies_run(account, tmp_path):
    reviewer, engine = account

    async def change(**kwargs):
        policy.save("deny", "chat")
        return '{"decision":"allow"}'

    reviewer.side_effect = change
    args = _args(UnifiedContext(session_id="chat"), tmp_path)
    assert not (await ExecTool().execute(**args, code="print(1)")).success
    engine.run.assert_not_awaited()


@pytest.mark.asyncio
async def test_missing_reviewer_does_not_silently_fall_back(account, tmp_path, monkeypatch):
    reviewer, engine = account
    broken = {"services": {"task": {"mode": "reference", "selection": {}}}}
    monkeypatch.setattr(
        tasks, "get_model_catalog_service", lambda: SimpleNamespace(load=lambda: broken)
    )
    assert {"id": "code_review", "group": "chat"} in tasks.task_kind_payload()
    assert not (
        await ExecTool().execute(**_args(UnifiedContext(), tmp_path), code="print(1)")
    ).success
    engine.run.assert_not_awaited()
    reviewer.assert_not_awaited()


@pytest.mark.asyncio
async def test_unattended_grant_independent_and_revocable(account, tmp_path):
    reviewer, engine = account
    policy.save("full", "chat")
    context = UnifiedContext(session_id="chat", metadata={"cron_job_id": "job"})
    args = _args(context, tmp_path)
    assert args["_execution_scope"].policy() == "auto"
    assert (await ExecTool().execute(**args, code="print(0)")).success
    context.runtime.code_review.scheduled_policy = "full"
    context.runtime.code_review.still_authorized = lambda: False
    assert not (await ExecTool().execute(**args, code="print(1)")).success
    engine.run.assert_awaited_once()
    reviewer.assert_awaited_once()
