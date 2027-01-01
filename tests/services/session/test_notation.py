"""Notation tables belong to a saved assistant reply, including alternate replies."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import HTTPException
import pytest

from deeptutor.api.routers import sessions
from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.services.session import SQLiteSessionStore, TurnRuntimeManager, notation


@pytest.fixture
def store(tmp_path, monkeypatch):
    store = SQLiteSessionStore(tmp_path / "notation.db")
    monkeypatch.setattr(sessions, "get_session_store", lambda: store)
    return store


def row(meaning, symbol="x", note=""):
    return {"symbol": symbol, "meaning": meaning, "note": note}


def test_scans_prose_skips_code_and_plain_text():
    for sample in [
        "选第二个选项。",
        "1. Read the book.\n2. Then reconsider.",
        "From $10 to $25",
        "https://example.com/?a=b",
        "$2+2=4$",
        chr(96) * 3 + "py\nx=0\n" + chr(96) * 3,
        "Use " + chr(96) + "x=f(1)" + chr(96),
    ]:
        assert not notation.has_symbols(sample), sample
    for sample in [r"有 $f$。", r"\(\Delta u\)", r"\[x\]", "α", "x_n", "x=2"]:
        assert notation.has_symbols(sample), sample


def test_entries_require_reply_evidence_and_preserve_local_redefinitions():
    rows = [row("时间", note="第一段"), row("空间", note="第二段")]
    raw = json.dumps({"rows": [*rows, rows[0], {}, row("invented", "z")]})
    assert notation._entries(raw, "$x$") == rows
    assert notation._entries('{"rows":[]}', "$x$") == []
    with pytest.raises(ValueError):
        notation._entries(raw, "$y$")
    with pytest.raises(ValueError):
        notation._entries(raw, r"Example $\zeta$")
    with pytest.raises(ValueError):
        notation._entries("not JSON", "$x$")


def test_tex_escapes_do_not_turn_into_controls_or_damage_valid_json():
    raw = r'''{"rows":[
      {"symbol":"\theta","meaning":"\u89d2度"},
      {"symbol":"\\nabla","meaning":"梯度","note":"$\nu$ 是法向量"},
      {"symbol":"\frac{a}{b}","meaning":"商"}
    ]}'''
    body = r"$\theta,\nabla,\frac{a}{b}$"
    assert notation._entries(raw, body) == [
        row("角度", r"\theta"),
        row("梯度", r"\nabla", r"$\nu$ 是法向量"),
        row("商", r"\frac{a}{b}"),
    ]
    assert notation._compact(r"\left(x\right)\rightarrow y") == r"(x)\rightarrowy"


@pytest.mark.asyncio
@pytest.mark.parametrize("dedicated", [True, False])
async def test_flash_uses_visible_output_budget_without_changing_profile(monkeypatch, dedicated):
    from contextlib import nullcontext

    from deeptutor.services.llm import config
    from deeptutor.services.model_selection import tasks

    flash = config.LLMConfig(
        binding="deepseek", model="deepseek-flash", api_key="test", reasoning_effort="max"
    )
    monkeypatch.setattr(tasks, "task_llm_scope", lambda kind: nullcontext(flash if dedicated else None))
    monkeypatch.setattr(config, "get_llm_config", lambda: flash)
    complete = AsyncMock(return_value=json.dumps({"rows": [row("variable")]}))
    monkeypatch.setattr("deeptutor.services.llm.complete", complete)
    assert await notation._generate({"reply": "$x$"}, "zh") == [row("variable")]
    complete.assert_awaited_once()
    options = complete.await_args.kwargs
    assert options["reasoning_effort"] == "none"
    assert options["response_format"] == {"type": "json_object"}
    assert options["max_tokens"] == 8192
    assert flash.reasoning_effort == "max"


@pytest.mark.asyncio
async def test_unusable_output_retries_once_but_empty_table_and_transport_errors_do_not(monkeypatch):
    from deeptutor.services.llm import LLMReasoningBudgetExhausted

    material = {"reply": "$x$"}
    other = SimpleNamespace(binding="openai", model="other")
    good = json.dumps({"rows": [row("variable")]})
    for first in ("", "invalid JSON", LLMReasoningBudgetExhausted("budget")):
        complete = AsyncMock(side_effect=[first, good])
        monkeypatch.setattr("deeptutor.services.llm.complete", complete)
        assert await notation._request_entries(material, "zh", other) == [row("variable")]
        initial, retry = [call.kwargs for call in complete.await_args_list]
        assert initial["max_tokens"] == 4096 and retry["max_tokens"] == 8192
        assert initial["prompt"] == retry["prompt"]
        assert "16 essential" in retry["system_prompt"]
        assert "reasoning_effort" not in initial and "response_format" not in initial
    complete = AsyncMock(side_effect=['{"rows":[]}', ConnectionError("offline"), "", ""])
    monkeypatch.setattr("deeptutor.services.llm.complete", complete)
    assert await notation._request_entries(material, "zh", other) == []
    with pytest.raises(ConnectionError):
        await notation._request_entries(material, "zh", other)
    with pytest.raises(ValueError, match="Empty notation response"):
        await notation._request_entries(material, "zh", other)
    assert complete.await_count == 4


@pytest.mark.asyncio
async def test_history_correction_follows_parent_and_does_not_leak(store, monkeypatch):
    sid = (await store.create_session())["id"]
    other = (await store.create_session())["id"]
    assert await sessions.get_notation_setting(sid) == {"enabled": False}
    question = await store.add_message(sid, "user", "讨论 $x$")
    a = await store.add_message(
        sid, "assistant", "取 $x$",
        metadata={"test": "preserved"},
        events=[{"type": "tool_call", "content": "secret-key"}],
    )
    answer = AsyncMock(return_value=[row("vector")])
    monkeypatch.setattr(notation, "_generate", answer)
    request = await sessions.generate_notation(sid, a)
    assert request["state"] == "pending"
    await asyncio.gather(*notation._TASKS)
    assert "secret-key" not in str(answer.await_args)
    old = await sessions.generate_notation(sid, a)
    assert old["state"] == "done"
    answer.assert_awaited_once()
    edit = sessions.NotationEdit(revision=old["revision"], rows=[row("corrected")])
    updated = await sessions.correct_notation(sid, a, edit)
    assert updated["edited"] and updated["revision"] != old["revision"]
    with pytest.raises(HTTPException) as exc:
        await sessions.correct_notation(sid, a, edit)
    assert exc.value.status_code == 409
    notation._finish(store, sid, a, old["revision"], [row("stale")])
    b = await store.add_message(sid, "assistant", "sibling $x$", parent_message_id=question)
    await store.add_message(sid, "user", "continue", parent_message_id=a)
    c = await store.add_message(sid, "assistant", "$x$")
    await store.add_message(sid, "user", "future $x$")
    pending, claimed = notation.claim(store, sid, c)
    assert claimed
    assert notation.claim(store, sid, c) == (pending, False)
    material = notation._material(store, sid, c, pending["revision"])
    assert material["definitions_nearest_first"] == [{**row("corrected"), "learner_edit": True}]
    assert all(s not in str(material) for s in ("sibling", "future", "secret-key"))
    lookup = sessions.NotationLookup(ids=[a, b, c])
    assert await sessions.get_notation_status(sid, lookup) == {str(a): updated, str(c): pending}
    assert await sessions.get_notation_status(other, lookup) == {}
    transcript = await store.get_session_with_messages(sid)
    assert all("notation" not in m["metadata"] for m in transcript["messages"])
    for owner, mid in [(other, a), (sid, question)]:
        with pytest.raises(HTTPException) as exc:
            await sessions.generate_notation(owner, mid)
        assert exc.value.status_code == 404
    with store._connect() as db:
        text, raw = db.execute("SELECT content, metadata_json FROM messages WHERE id=?", (a,)).fetchone()
        assert text == "取 $x$"
        assert json.loads(raw)["test"] == "preserved"


@pytest.mark.asyncio
async def test_expired_jobs_can_be_retried_without_overwriting_new_results(store):
    sid = (await store.create_session())["id"]
    job = dict(notation.pending(), started=1)
    mid = await store.add_message(sid, "assistant", "$x$", metadata={"notation": job})
    assert notation.fetch(store, sid, [mid])[str(mid)]["state"] == "failed"
    new_job, claimed = notation.claim(store, sid, mid)
    assert claimed and job["revision"] != new_job["revision"]
    notation._finish(store, sid, mid, job["revision"], [row("obsolete")])
    assert notation.fetch(store, sid, [mid])[str(mid)] == new_job
    notation._finish(store, sid, mid, new_job["revision"], [])
    result, claimed = notation.claim(store, sid, mid)
    assert not claimed and result["state"] == "empty"


@pytest.mark.asyncio
async def test_dedicated_task_model_receives_no_other_data(monkeypatch):
    from contextlib import contextmanager

    from deeptutor.services.llm import config
    from deeptutor.services.model_selection import tasks

    @contextmanager
    def task(kind):
        assert kind == tasks.TaskKind.NOTATION
        yield object()

    monkeypatch.setattr(tasks, "task_llm_scope", task)
    monkeypatch.setattr(config, "get_llm_config", lambda: None)
    complete = AsyncMock(return_value=json.dumps({"rows": [row("parameter")]}))
    monkeypatch.setattr("deeptutor.services.llm.complete", complete)
    material = {"reply": r"$x$"}
    assert await notation._generate(material, "zh", {"invalid": "ignored"}) == [row("parameter")]
    kwargs = complete.await_args.kwargs
    assert json.loads(kwargs["prompt"]) == material
    assert "Never solve" in kwargs["system_prompt"]


@pytest.mark.asyncio
@pytest.mark.parametrize("reserved", [False, True])
async def test_automatic_work_is_opt_in_persisted_and_nonblocking(store, monkeypatch, reserved):
    runtime = TurnRuntimeManager(store)
    tutor = ["取 $x$。"]
    started, release = asyncio.Event(), asyncio.Event()

    class FakeBuilder:
        def __init__(self, *args, **kwargs):
            pass

        async def build(self, **kwargs):
            return SimpleNamespace(
                conversation_history=[], conversation_summary="", context_text="", token_count=0, budget=0
            )

    class FakeChat:
        async def handle(self, context):
            yield StreamEvent(type=StreamEventType.CONTENT, source="chat", stage="responding", content=tutor[0])
            yield StreamEvent(type=StreamEventType.DONE, source="chat")

    async def wait_until_released(*args):
        started.set()
        await release.wait()
        return [row("position")]

    model = AsyncMock(side_effect=wait_until_released)
    monkeypatch.setattr(notation, "_generate", model)
    monkeypatch.setattr("deeptutor.services.llm.config.get_llm_config", lambda: SimpleNamespace())
    monkeypatch.setattr("deeptutor.services.session.context_builder.ContextBuilder", FakeBuilder)
    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", FakeChat)
    monkeypatch.setattr(runtime, "_maybe_generate_session_title", AsyncMock())

    async def run(**options):
        session, turn = await runtime.start_turn({
            "capability": "chat", "content": "continue", "language": "zh", **options
        })
        async for _ in runtime.subscribe_turn(turn["id"], after_seq=0):
            pass
        saved = await store.get_turn(turn["id"])
        assert saved["status"] == "completed", saved["error"]
        last = (await store.get_messages(session["id"]))[-1]
        return session["id"], last["id"]

    default, unmarked = await run()
    assert not notation.fetch(store, default, [unmarked])
    model.assert_not_called()
    try:
        first = {"config": {"_notation_enabled": True}}
        if reserved:
            first["client_submission_id"] = "notation-first"
            first["session_id"] = await store.reserve_submission("notation-first", "digest", None)
        sid, mid = await asyncio.wait_for(run(**first), timeout=10)
        assert await sessions.get_notation_setting(sid) == {"enabled": True}
        await asyncio.wait_for(started.wait(), timeout=3)
        assert notation.fetch(store, sid, [mid])[str(mid)]["state"] == "pending"
    finally:
        release.set()
        await asyncio.gather(*notation._TASKS)
    assert notation.fetch(store, sid, [mid])[str(mid)]["rows"] == [row("position")]
    tutor[0] = "结束。"
    await run(session_id=sid)
    assert model.await_count == 1
    await sessions.set_notation_setting(sid, sessions.NotationSetting(enabled=False))
    tutor[0] = "$x$"
    await run(session_id=sid, config={"_notation_enabled": True})
    assert await sessions.get_notation_setting(sid) == {"enabled": False}
    assert model.await_count == 1
    assert notation.fetch(store, sid, [mid])[str(mid)]["state"] == "done"
