"""Exercise the complete mastery summary request using an offline OpenAI SDK."""

import asyncio
from collections import OrderedDict
from contextlib import nullcontext
import json
from unittest.mock import AsyncMock

from openai import _base_client
import pytest

from deeptutor.capabilities.mastery.memory import MasteryContextBuilder
from deeptutor.services.config.model_catalog import ModelCatalogService
from deeptutor.services.llm import factory, metrics
from deeptutor.services.llm.config import (
    LLMConfig,
    get_llm_config,
    reset_scoped_llm_config,
    set_scoped_llm_config,
)
from deeptutor.services.llm.provider_core import openai_compat_provider as compat
from deeptutor.services.llm.provider_factory import build_isolated_provider
from deeptutor.services.model_selection import tasks
from deeptutor.services.settings.registry_edit import merge_registry_edit


def _catalog(tmp_path, monkeypatch, choice):
    monkeypatch.setattr(
        "deeptutor.services.session.context_builder.get_local_encoding", lambda: None
    )
    service = ModelCatalogService(path=tmp_path / "model_catalog.json")
    catalog = service.load()
    target = "task" if choice == "profiles" else "llm"
    for source in ("llm", "task"):
        catalog["services"][source].update(
            profiles=[
                {
                    "id": source,
                    "name": source,
                    "binding": "deepseek",
                    "api_key": source + "-key",
                    "base_url": f"https://{source}.invalid/v1",
                    "models": [
                        {
                            "id": "flash",
                            "model": "deepseek-flash",
                            "reasoning_effort": "max",
                            "context_window": 1048576,
                        }
                    ],
                }
            ],
            active_profile_id=source,
            active_model_id="flash",
        )
    if choice:
        data = {"task_kind": "mastery_history_summary", "mode": choice}
        if choice == "reference":
            data["selection"] = {"profile_id": target, "model_id": "flash"}
        else:
            data.update(active_profile_id=target, active_model_id="flash")
        catalog = merge_registry_edit(catalog, {"kind": "task_choice", "task": data})
    service.save(catalog)
    monkeypatch.setattr(tasks, "get_model_catalog_service", lambda: service)
    monkeypatch.setattr(
        "deeptutor.services.config.provider_runtime.get_model_catalog_service", lambda: service
    )
    return service


@pytest.mark.asyncio
@pytest.mark.parametrize("choice", [None, "reference", "profiles"])
async def test_mastery_summary_uses_the_selected_provider_and_budget(monkeypatch, tmp_path, choice):
    _catalog(tmp_path, monkeypatch, choice)
    config = LLMConfig(
        model="MiniMax-M4",
        binding="minimax",
        provider_name="minimax",
        api_format="openai_chat",
        base_url="https://minimax.invalid/v1",
        api_key="fixture-key",
        context_window=1_000_000,
        reasoning_effort="xhigh",
    )
    monkeypatch.delenv("DEEPTUTOR_CHAT_ENGINE", raising=False)
    monkeypatch.setattr(
        "deeptutor.agents.base_agent.get_agent_params", lambda _: {"temperature": 0.7}
    )
    monkeypatch.setattr(factory, "chain_configured", lambda: False)
    monkeypatch.setattr(compat, "get_stream_idle_timeout_seconds", lambda: 10)
    # Two legacy messages exceed the 20k history plan. Only the older one needs folding.
    store = AsyncMock()
    store.get_session.return_value = {}
    store.get_messages_for_context.return_value = [
        {"id": 1, "role": "user", "content": "How? " * 8400},
        {"id": 2, "role": "assistant", "content": "Here " * 8400},
    ]
    memory = {
        "version": 1,
        "covered_archive_ids": ["hs-tutor-1"],
        "learner_state": [],
        "preferences": [],
        "open_items": [{"note": "Question pending", "archive_ids": ["hs-tutor-1"]}],
        "teaching_history": [],
        "source_anchors": [],
    }
    requests = []
    destinations = []
    # Supported SDK versions use either httpx or httpx2.
    http = getattr(_base_client, "httpx2", None) or _base_client.httpx

    def handle(request):
        requests.append(json.loads(request.content))
        destinations.append((request.url.host, request.headers["authorization"]))
        text = json.dumps(memory) if len(requests) == 1 else "OK"
        chunk = {
            "id": "test",
            "model": requests[-1]["model"],
            "object": "chat.completion.chunk",
            "created": 1,
            "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": "stop"}],
        }
        return http.Response(
            200,
            headers={"Content-Type": "text/event-stream"},
            content=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode(),
        )

    async with http.AsyncClient(transport=http.MockTransport(handle)) as client:
        monkeypatch.setattr(
            compat,
            "openai_sdk_client_kwargs",
            lambda **kw: dict(
                api_key=kw["api_key"], base_url=kw["base_url"], http_client=client, max_retries=0
            ),
        )
        monkeypatch.setattr(
            factory,
            "acquire_runtime_provider",
            lambda cfg: nullcontext(build_isolated_provider(cfg)),
        )
        token = set_scoped_llm_config(config)
        skip_ledger = metrics.measurement_active.set(True)
        try:
            built = await MasteryContextBuilder(store).build(session_id="sdk", llm_config=config)
            assert built.budget == 20000
            store.update_summary.assert_awaited_once_with("sdk", built.conversation_summary, 1)
            assert json.loads(built.conversation_summary) == memory
            reply = [part async for part in factory.stream(prompt="Continue", max_retries=0)]
            assert "".join(reply) == "OK"
        finally:
            metrics.measurement_active.reset(skip_ledger)
            reset_scoped_llm_config(token)

    target = {"reference": "llm", "profiles": "task"}.get(choice)
    tutor = ("minimax.invalid", "Bearer fixture-key")
    summary = (f"{target}.invalid", f"Bearer {target}-key") if target else tutor
    assert destinations == [summary, tutor]
    assert "How? " in str(requests[0]["messages"])
    assert "Here " not in str(requests[0]["messages"])
    assert [(r["model"], r["max_tokens"], r["reasoning_effort"]) for r in requests] == [
        ("deepseek-flash" if choice else "MiniMax-M4", 8192, "low"),
        ("MiniMax-M4", 4096, "xhigh"),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [asyncio.CancelledError, RuntimeError])
async def test_pinned_summary_restores_tutor_even_on_failure(monkeypatch, tmp_path, failure):
    service = _catalog(tmp_path, monkeypatch, "reference")
    catalog = service.load()
    catalog["services"]["llm"]["profiles"][0]["models"][0]["context_window"] = 12000
    service.save(catalog)
    monkeypatch.setenv("DEEPTUTOR_CHAT_ENGINE", "typescript-native")
    store = AsyncMock()
    store.get_session.return_value = {}
    store.get_messages_for_context.return_value = [
        {"id": i, "role": "user", "content": "X" * 5000} for i in range(1, 21)
    ]
    builder = MasteryContextBuilder(store)
    tutor = LLMConfig(model="MiniMax-M4", binding="minimax", api_key="tutor")
    calls = []

    async def fail(**kwargs):
        calls.append((get_llm_config().model, kwargs["summary_budget"], len(builder._summary_rows)))
        raise failure()

    monkeypatch.setattr(builder, "_summarize", fail)
    token = set_scoped_llm_config(tutor)
    try:
        turn = builder.build(session_id="fail", llm_config=tutor)
        if failure is asyncio.CancelledError:
            with pytest.raises(asyncio.CancelledError):
                await turn
        else:
            built = await turn
            assert built.token_count <= built.budget == 20000
        assert get_llm_config() is tutor
    finally:
        reset_scoped_llm_config(token)
    # The small summary window controls the batch, not the tutor's context.
    assert calls == [("deepseek-flash", 1680, 2)]
    store.update_summary.assert_not_awaited()


@pytest.mark.asyncio
async def test_switch_summary_model_during_cooldown_in_the_same_session(monkeypatch, tmp_path):
    from deeptutor.capabilities.mastery import memory
    from deeptutor.services.session.context_builder import _ContextSummaryAgent

    service = _catalog(tmp_path, monkeypatch, None)
    monkeypatch.delenv("DEEPTUTOR_CHAT_ENGINE", raising=False)
    monkeypatch.setattr(memory, "_truncation_backoff", OrderedDict())
    monkeypatch.setattr("deeptutor.agents.base_agent.get_agent_params", lambda _: {})
    store = AsyncMock()
    store.get_session.return_value = {}
    store.get_messages_for_context.return_value = [
        {"id": 1, "role": "user", "content": "A" * 42000},
        {"id": 2, "role": "assistant", "content": "B" * 42000},
    ]
    tutor = LLMConfig(model="MiniMax-M4", binding="minimax", api_key="tutor")
    calls = []

    async def stream(agent, **kwargs):
        calls.append(agent.model)
        kwargs["outcome"].finish_reason = "length"
        yield "{"

    monkeypatch.setattr(_ContextSummaryAgent, "stream_llm", stream)
    token = set_scoped_llm_config(tutor)
    try:
        for step in range(3):
            if step == 2:
                catalog = service.load()
                catalog["services"]["task"]["overrides"] = {
                    "mastery_history_summary": {
                        "mode": "reference",
                        "selection": {"profile_id": "llm", "model_id": "flash"},
                    }
                }
                service.save(catalog)
            await MasteryContextBuilder(store).build(session_id="switch", llm_config=tutor)
    finally:
        reset_scoped_llm_config(token)
    assert calls == ["MiniMax-M4", "deepseek-flash"]
    store.update_summary.assert_not_awaited()
