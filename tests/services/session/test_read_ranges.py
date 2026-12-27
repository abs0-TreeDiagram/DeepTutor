"""Reading ranges remain attached to one answer even as the visible branch changes."""

from __future__ import annotations

import json
from types import SimpleNamespace

from fastapi import FastAPI
import httpx
import pytest

from deeptutor.api.routers import sessions
from deeptutor.capabilities.mastery.memory import MasteryContextBuilder
from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.services.session._turn_runtime_shared import (
    _format_side_chat_context,
    _resolve_side_chat_context,
)
from deeptutor.services.session.context_builder import ContextBuilder
from deeptutor.services.session.read_ranges import read_excerpts
from deeptutor.services.session.sqlite_store import SQLiteSessionStore
from deeptutor.services.session.turn_runtime import TurnRuntimeManager


def _range(text, start=0, state="understood"):
    return {
        "state": state,
        "start": start,
        "end": start + len(text),
        "quote": text,
        "prefix": "",
        "suffix": "",
    }


@pytest.mark.asyncio
async def test_api_stores_only_assistant_ranges_without_altering_other_metadata(tmp_path, monkeypatch):
    path = tmp_path / "history.db"
    store = SQLiteSessionStore(path)
    app = FastAPI()
    app.include_router(sessions.router, prefix="/api/sessions")
    monkeypatch.setattr(sessions, "get_session_store", lambda: store)
    await store.create_session(session_id="one")
    await store.create_session(session_id="other")
    user = await store.add_message("one", "user", "What is E?")
    reply = await store.add_message("one", "assistant", "First\n\nSecond", metadata={"x": 42})
    before = await store.get_session("one")
    ranges = [_range("First"), _range("Second", 7, "confused")]
    url = f"/one/messages/{reply}/read-ranges"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test/api/sessions/"
    ) as api:
        assert (await api.get("/one/read-ranges")).json() == {
            "messages": {},
            "supports_turn_ranges": True,
        }
        assert (await api.get("/missing/read-ranges")).status_code == 404
        for target in [f"/one/messages/{user}/read-ranges", f"/other/messages/{reply}/read-ranges"]:
            assert (await api.put(target, json={"ranges": ranges})).status_code == 404
        for invalid in [
            [{"start": 0, "end": 1, "quote": "F"}],
            [_range("First", state="read")],
            [_range(" ")],
            [_range("xyz"), _range("y", 1, "confused")],
            [_range("x", -1)],
            [_range("A" * 120_001)],
            [_range("x", i) for i in range(65)],
            [_range("📚")],  # Two UTF-16 units, unlike Python's len.
        ]:
            assert (await api.put(url, json={"ranges": invalid})).status_code == 422
        assert (await api.put(url, json={"ranges": ranges})).json() == {"ranges": ranges}
        store = SQLiteSessionStore(path)
        assert (await api.get("/one/read-ranges")).json()["messages"] == {str(reply): ranges}
        assert (await api.get("/other/read-ranges")).json()["messages"] == {}
        assert "read_ranges" not in (await api.get("/one")).text
        assert await store.get_session("one") == before
        assert (await api.put(url, json={"ranges": []})).status_code == 200
        assert (await api.get("/one/read-ranges")).json()["messages"] == {}
        row = (await store.get_messages_for_context("one"))[-1]
        assert row["metadata"] == {"x": 42}
        assert row["content"] == "First\n\nSecond"


@pytest.mark.asyncio
async def test_mastery_marks_survive_a_paused_turn_and_follow_only_its_answer(tmp_path, monkeypatch):
    path = tmp_path / "history.db"
    store = SQLiteSessionStore(path)
    await store.create_session(session_id="one")
    await store.create_session(session_id="other")
    turn = (await store.create_turn("one", capability="mastery_path"))["id"]
    await store.update_turn_status(turn, "waiting_input")
    key = f"turn:{turn}"
    ranges = [_range("First"), _range("Second", 7, "confused")]
    app = FastAPI()
    app.include_router(sessions.router, prefix="/api/sessions")
    monkeypatch.setattr(sessions, "get_session_store", lambda: store)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test/api/sessions/"
    ) as api:
        url = f"/one/messages/turn%3A{turn}/read-ranges"
        assert (await api.put(url, json={"ranges": ranges})).status_code == 200
        store = SQLiteSessionStore(path)
        assert (await api.get("/one/read-ranges")).json()["messages"] == {key: ranges}
    assert not await store.set_read_ranges("other", key, ranges)
    assert await store.get_pending_read_ranges("one", turn) == ranges
    assert await store.get_pending_read_ranges("other", turn) == []
    assert await store.get_read_ranges("other") == {}
    assert await store.set_read_ranges("one", key, [])
    assert await store.get_read_ranges("one") == {}
    await store.update_turn_status(turn, "running")
    assert await store.set_read_ranges("one", key, ranges)
    reply = await store.add_message("one", "assistant", "First\n\nSecond", metadata={"x": 42})
    sibling = await store.add_message("one", "assistant", "A different answer")
    assert not await store.link_turn_message(turn, await store.add_message("other", "assistant", "x"))
    assert await store.get_read_ranges("one") == {key: ranges}
    assert await store.link_turn_message(turn, reply)
    assert not await store.link_turn_message(turn, sibling)
    await store.update_turn_status(turn, "completed")
    assert await store.get_read_ranges("one") == {str(reply): ranges}
    assert await store.get_pending_read_ranges("one", turn) == []
    # A save initiated while paused can reach the server after completion.
    assert await store.set_read_ranges("one", key, ranges[:1])
    assert await store.get_read_ranges("one") == {str(reply): ranges[:1]}
    first, other = await store.get_messages_for_context("one")
    assert first["metadata"] == {"x": 42, "read_ranges": ranges[:1]}
    assert "read_ranges" not in other["metadata"]


@pytest.mark.asyncio
async def test_pending_marks_require_live_mastery_and_are_discarded_if_no_answer(tmp_path):
    store = SQLiteSessionStore(tmp_path / "history.db")
    await store.create_session(session_id="one")
    turn = (await store.create_turn("one", capability="chat"))["id"]
    assert not await store.set_read_ranges("one", f"turn:{turn}", [_range("x")])
    await store.update_turn_status(turn, "completed")
    turn = (await store.create_turn("one", capability="mastery_path"))["id"]
    key = f"turn:{turn}"
    assert await store.set_read_ranges("one", key, [_range("x")])
    await store.update_turn_status(turn, "failed")
    assert not await store.set_read_ranges("one", key, [_range("y")])
    assert await store.get_read_ranges("one") == {}
    with store._connect() as conn:
        assert not conn.execute("SELECT 1 FROM pending_turn_read_ranges").fetchone()


@pytest.mark.asyncio
async def test_upgrade_removes_only_old_receipts_and_ignores_later_legacy_imports(tmp_path):
    path = tmp_path / "history.db"
    store = SQLiteSessionStore(path)
    await store.create_session(session_id="one")
    old = {"start": 0, "end": 5, "quote": "First"}
    current = _range("Second", 7, "confused")
    first = await store.add_message(
        "one", "assistant", "First", metadata={"read_ranges": [old], "x": 42}
    )
    second = await store.add_message(
        "one", "assistant", "First, Second", metadata={"read_ranges": [old, current]}
    )
    before = await store.get_session("one")
    with store._connect() as conn:
        # Simulate the previous release and a partially updated row.
        conn.execute("DROP TABLE session_data_migrations")
    store = SQLiteSessionStore(path)
    assert await store.get_session("one") == before
    assert await store.get_read_ranges("one") == {str(second): [current]}
    rows = await store.get_messages_for_context("one")
    assert rows[0]["id"] == first
    assert rows[0]["metadata"] == {"x": 42}
    assert rows[1]["metadata"]["read_ranges"] == [current]
    await store.add_message("one", "assistant", "Legacy", metadata={"read_ranges": [old]})
    assert await store.get_read_ranges("one") == {str(second): [current]}
    assert not read_excerpts((await store.get_messages_for_context("one"))[-1:])
    assert await SQLiteSessionStore(path).get_read_ranges("one") == {str(second): [current]}


@pytest.mark.asyncio
@pytest.mark.parametrize("builder_class", [ContextBuilder, MasteryContextBuilder])
async def test_read_ranges_respect_ancestry_and_survive_context_compaction(tmp_path, builder_class):
    store = SQLiteSessionStore(tmp_path / "history.db")
    await store.create_session(session_id="one")
    user = await store.add_message("one", "user", "What is E?")
    first = await store.add_message("one", "assistant", "First, second, last.")
    sibling = await store.add_message("one", "assistant", "Revised.", parent_message_id=user)
    builder = builder_class(store)

    async def build(leaf):
        return await builder.build(
            session_id="one",
            llm_config=SimpleNamespace(max_tokens=4096, model="test", context_window=32768),
            language="zh",
            leaf_message_id=leaf,
        )

    assert not (await build(first)).reading_context
    ranges = [_range("First"), _range("last.", 15, "confused")]
    assert await store.set_read_ranges("one", str(first), ranges)
    assert not (await build(sibling)).reading_context
    assert not (await build(user)).reading_context
    result = await build(first)
    assert result.conversation_history[-1]["content"] == "First, second, last."
    assert json.loads(result.reading_context.splitlines()[-1]) == {
        "opening": "First, second, last.",
        "understood": ["First"],
        "confused": ["last."],
    }
    assert "阅读情况未知" in result.reading_context
    assert "仅在与当前问题相关时" in result.reading_context
    assert "不据此评分" in result.reading_context
    await store.update_summary("one", "Stored summary", first)
    assert (await build(first)).reading_context == result.reading_context
    assert await store.set_read_ranges("one", str(first), [])
    assert not (await build(first)).reading_context
    assert (await store.get_session("one"))["compressed_summary"] == "Stored summary"


@pytest.mark.asyncio
async def test_side_chat_refreshes_marks_beyond_transcript_limit(tmp_path):
    store = SQLiteSessionStore(tmp_path / "history.db")
    await store.create_session(session_id="one")
    user = await store.add_message("one", "user", "Original")
    first = await store.add_message("one", "assistant", "A" * 8_000 + "尾段")
    sibling = await store.add_message("one", "assistant", "Revised", parent_message_id=user)
    await store.set_read_ranges("one", str(first), [_range("尾段", 8000, "confused")])
    ctx = {"parent_session_id": "one", "source_message_id": first}
    side = await _resolve_side_chat_context(store, ctx)
    assert "尾段" not in side["conversation_messages"][-1]["content"]
    assert '"confused": ["尾段"]' in _format_side_chat_context(side, language="zh")
    assert "never affect grades" in _format_side_chat_context(side, language="en")
    other = await _resolve_side_chat_context(store, {**ctx, "source_message_id": sibling})
    assert "尾段" not in _format_side_chat_context(other)
    await store.set_read_ranges("one", str(first), [])
    assert "尾段" not in _format_side_chat_context(await _resolve_side_chat_context(store, ctx))
    assert "read_excerpts" not in await _resolve_side_chat_context(store, side)
    assert len(await store.get_messages("one")) == 3


@pytest.mark.asyncio
async def test_replacement_and_purge_drop_marks(tmp_path):
    store = SQLiteSessionStore(tmp_path / "history.db")
    await store.create_session(session_id="one")
    user = await store.add_message("one", "user", "Question")
    reply = await store.add_message("one", "assistant", "A")
    assert await store.set_read_ranges("one", str(reply), [_range("A")])
    new = await store.add_message(
        "one", "assistant", "B", parent_message_id=user, replace_assistant_message_id=reply
    )
    assert await store.get_read_ranges("one") == {}
    assert not await store.set_read_ranges("one", str(reply), [_range("A")])
    assert await store.set_read_ranges("one", str(new), [_range("B")])
    assert await store.soft_delete_session("one")
    assert await store.get_read_ranges("one") is None
    assert not await store.set_read_ranges("one", str(new), [])
    assert await store.restore_session("one")
    assert await store.get_read_ranges("one") == {str(new): [_range("B")]}
    assert await store.delete_session("one")
    await store.create_session(session_id="one")
    assert await store.get_read_ranges("one") == {}


def test_snapshot_is_bounded_and_preserves_both_ends_of_long_selections():
    rows = [
        {
            "role": "assistant",
            "content": f"Answer {i}",
            "metadata": {"read_ranges": [_range("开始" + "x" * 80_000 + "读到这里")]},
        }
        for i in range(30)
    ]
    excerpt = read_excerpts(rows)
    assert len(excerpt) <= 4800
    assert "Answer 29" in excerpt
    assert "开始" in excerpt and "读到这里" in excerpt


def test_snapshot_preserves_questions_ahead_of_recent_understood_text():
    rows = [
        {
            "role": "assistant",
            "content": f"Answer {i}",
            "metadata": {"read_ranges": [_range("\\" * 12_000)]},
        }
        for i in range(20)
    ]
    rows[0]["metadata"]["read_ranges"] = [_range("Why here?", state="confused")]
    excerpt = read_excerpts(rows)
    assert len(excerpt) <= 4_800
    entries = [json.loads(line) for line in excerpt.splitlines()]
    assert entries[0] == {"opening": "Answer 0", "confused": ["Why here?"]}
    assert entries[-1]["opening"] == "Answer 19"
    assert entries[-1]["understood"]


@pytest.fixture
def local_runtime(tmp_path, monkeypatch):
    store = SQLiteSessionStore(tmp_path / "runtime.db")
    runtime = TurnRuntimeManager(store)

    async def noop(*args, **kwargs):
        pass

    config = SimpleNamespace(model="test", binding="openai", context_window=32768, max_tokens=4096)
    monkeypatch.setattr(
        "deeptutor.services.model_selection.runtime.activate_llm_selection", lambda _: (config, None)
    )
    monkeypatch.setattr(runtime, "_maybe_generate_session_title", noop)
    monkeypatch.setattr(
        "deeptutor.services.memory.get_memory_store",
        lambda: SimpleNamespace(read_l3_concat=lambda: "", emit=noop),
    )
    return store, runtime


@pytest.mark.asyncio
async def test_mastery_runtime_reads_marks_before_the_next_model_round(local_runtime, monkeypatch):
    store, runtime = local_runtime
    seen = []

    class Tutor:
        async def handle(self, context):
            yield StreamEvent(type=StreamEventType.CONTENT, source="chat", content="Explanation.")
            yield StreamEvent(type=StreamEventType.WAIT_FOR_INPUT, source="chat", content="Ready?")
            await context.runtime.wait_for_user_reply()
            seen.append(await context.runtime.pending_reading_context())
            yield StreamEvent(type=StreamEventType.CONTENT, source="chat", content="Done.")
            yield StreamEvent(type=StreamEventType.DONE, source="mastery_path")

    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", Tutor)
    await store.create_session(session_id="main")
    _, turn = await runtime.start_turn(
        {
            "type": "start_turn",
            "content": "Teach",
            "session_id": "main",
            "capability": "mastery_path",
            "language": "en",
        }
    )
    tid = turn["id"]
    marks = [_range("Explanation.", state="confused")]
    async for event in runtime.subscribe_turn(tid, after_seq=0):
        if event["type"] == "wait_for_input":
            assert await store.set_read_ranges("main", f"turn:{tid}", marks)
            assert await runtime.submit_user_reply(tid, text="What does the marked part mean?")
    assert len(seen) == 1
    assert '"confused": ["Explanation."]' in seen[0]
    answer_id = (await store.get_turn(tid))["assistant_message_id"]
    assert await store.get_read_ranges("main") == {str(answer_id): marks}


@pytest.mark.asyncio
async def test_marked_reply_reaches_both_turns_without_a_synthetic_chat_message(
    local_runtime, monkeypatch
):
    store, runtime = local_runtime
    seen = []

    class Tutor:
        async def handle(self, context):
            seen.append(context)
            yield StreamEvent(type=StreamEventType.CONTENT, source="chat", content="OK")
            yield StreamEvent(type=StreamEventType.DONE, source="chat")

    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", Tutor)
    await store.create_session(session_id="main")
    await store.add_message("main", "user", "Question")
    reply = await store.add_message("main", "assistant", "Intro. Derivation.")
    await store.set_read_ranges(
        "main", str(reply), [_range("Intro."), _range("Derivation.", 7, "confused")]
    )
    for sid, options in [
        ("main", {"parent_message_id": reply}),
        (
            None,
            {"selection_tutor_context": {"parent_session_id": "main", "source_message_id": reply}},
        ),
    ]:
        _, turn = await runtime.start_turn(
            {
                "type": "start_turn",
                "content": "Why?",
                "session_id": sid,
                "capability": "chat",
                "tools": [],
                "knowledge_bases": [],
                "attachments": [],
                "language": "en",
                **options,
            }
        )
        async for _ in runtime.subscribe_turn(turn["id"], after_seq=0):
            pass
    assert len(seen) == 2
    for context in [seen[0].metadata["reading_context"], seen[1].sidebar_context]:
        assert '"understood": ["Intro."]' in context
        assert '"confused": ["Derivation."]' in context
    assert seen[1].metadata["reading_context"] == ""
    assert [row["content"] for row in await store.get_messages("main")] == [
        "Question",
        "Intro. Derivation.",
        "Why?",
        "OK",
    ]
