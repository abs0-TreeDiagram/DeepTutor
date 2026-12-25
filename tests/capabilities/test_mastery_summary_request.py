"""Exercise the complete mastery summary request using an offline OpenAI SDK."""

from contextlib import nullcontext
import json
from unittest.mock import AsyncMock

from openai import _base_client
import pytest

from deeptutor.capabilities.mastery.memory import MasteryContextBuilder
from deeptutor.services.llm import factory, metrics
from deeptutor.services.llm.config import LLMConfig, reset_scoped_llm_config, set_scoped_llm_config
from deeptutor.services.llm.provider_core import openai_compat_provider as compat
from deeptutor.services.llm.provider_factory import build_isolated_provider


@pytest.mark.asyncio
async def test_mastery_summary_has_its_own_output_and_reasoning_budget(monkeypatch):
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
    monkeypatch.setattr(
        "deeptutor.services.session.context_builder.get_local_encoding", lambda: None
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
    # Supported SDK versions use either httpx or httpx2.
    http = getattr(_base_client, "httpx2", None) or _base_client.httpx

    def handle(request):
        requests.append(json.loads(request.content))
        text = json.dumps(memory) if len(requests) == 1 else "OK"
        chunk = {
            "id": "test",
            "model": config.model,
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
        provider = build_isolated_provider(config)
        monkeypatch.setattr(factory, "acquire_runtime_provider", lambda _: nullcontext(provider))
        token = set_scoped_llm_config(config)
        skip_ledger = metrics.measurement_active.set(True)
        try:
            built = await MasteryContextBuilder(store).build(session_id="sdk", llm_config=config)
            store.update_summary.assert_awaited_once_with("sdk", built.conversation_summary, 1)
            assert json.loads(built.conversation_summary) == memory
            reply = [part async for part in factory.stream(prompt="Continue", max_retries=0)]
            assert "".join(reply) == "OK"
        finally:
            metrics.measurement_active.reset(skip_ledger)
            reset_scoped_llm_config(token)

    assert [(r["model"], r["max_tokens"], r["reasoning_effort"]) for r in requests] == [
        ("MiniMax-M4", 8192, "low"),
        ("MiniMax-M4", 4096, "xhigh"),
    ]
