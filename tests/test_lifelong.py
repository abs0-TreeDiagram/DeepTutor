from concurrent.futures import ThreadPoolExecutor
import json
import time
from types import SimpleNamespace

import pytest

from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.services.session import SQLiteSessionStore
from deeptutor.services.session import lifelong as life
from deeptutor.services.session.turn_runtime import TurnRuntimeManager


@pytest.fixture()
def store(tmp_path):
    return SQLiteSessionStore(tmp_path / "topics.sqlite3")


@pytest.mark.asyncio
async def test_topic_runtime(store, monkeypatch):
    captured = []

    class FakeOrchestrator:
        async def handle(self, context):
            captured.append(context.memory_context)
            yield StreamEvent(
                type=StreamEventType.CONTENT,
                source="chat",
                stage="responding",
                content="answer",
                metadata={"call_kind": "llm_final_response"},
            )
            yield StreamEvent(type=StreamEventType.DONE, source="chat")

    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", FakeOrchestrator)
    monkeypatch.setattr("deeptutor.services.llm.config.get_llm_config", lambda: SimpleNamespace())
    runtime = TurnRuntimeManager(store)
    main = life.graph(store, True)["main"]
    pos = store._add_message_sync(main, "user", "source")
    sid = life.fork(store, main, "独立讨论", pos)["session_id"]

    async def send(expected):
        _, turn = await runtime.start_turn(
            {
                "type": "start_turn",
                "content": "question",
                "session_id": sid,
                "language": "zh",
                "config": {"_lifelong_head": expected},
            }
        )
        return [event async for event in runtime.subscribe_turn(turn["id"], after_seq=0)]

    events = await send(0)
    assert any("source" in m for m in captured), events
    session = await store.get_session_with_messages(sid)
    assert [m["role"] for m in session["messages"]] == ["user", "assistant"]
    assert len(life.history(store, main)["items"]) == 1
    events = await send(0)
    assert any("刷新" in str(e) for e in events), events
    assert len(life.history(store, sid)["items"]) == 2
    await send(session["lifelong_head"])
    assert len(life.history(store, sid)["items"]) == 4


def test_side_chat_and_draft_are_not_duplicate_turns(store):
    main = life.graph(store, True)["main"]
    thread = store._create_session_sync("侧聊")["id"]
    store._update_session_preferences_sync(
        thread, {"session_kind": "selection_tutor", "parent_session_id": main}
    )
    store._add_message_sync(thread, "user", "before")
    sid = life.fork(store, main, "跟进", thread=thread)["session_id"]
    store._add_message_sync(thread, "assistant", "after")
    body = life.background(store, sid, "")
    assert "before" in body and "after" not in body
    assert not life.history(store, sid)["items"]
    assert life.draft_input(store, sid, None)["title"] == "跟进"
    assert life.graph(store)["lines"][-1]["state"] == "open"
    with pytest.raises(ValueError):
        life.fork(store, sid, "无关", thread=thread)


def test_open_main_atomic_and_keep_normal_chats(store):
    sid = store._create_session_sync("普通对话")["id"]
    question = store._add_message_sync(sid, "user", "旧问题")
    store._add_message_sync(sid, "assistant", "旧版本")
    store._add_message_sync(sid, "assistant", "新版本", parent_message_id=question)
    before = store._get_messages_sync(sid)
    assert life.graph(store)["main"] is None
    with ThreadPoolExecutor(4) as pool:
        mains = list(pool.map(lambda _: life.graph(store, True)["main"], range(8)))
    assert len(set(mains)) == 1
    assert not store._soft_delete_session_sync(mains[0])
    assert store._get_messages_sync(sid) == before
    assert store._soft_delete_session_sync(sid)
    assert store._restore_session_sync(sid)


def test_close_resume_and_separation(store):
    main = life.graph(store, True)["main"]
    start = store._add_message_sync(main, "user", "math")
    store._add_message_sync(main, "assistant", "not inherited")
    sid = life.fork(store, main, "拓扑", start, "选文")["session_id"]
    assert "math" in life.background(store, sid, "")
    assert "not inherited" not in life.background(store, sid, "")
    q = store._add_message_sync(sid, "user", "branch")
    a = store._add_message_sync(sid, "assistant", "answer")
    with pytest.raises(ValueError, match="刷新"):
        life.close(store, sid, "merged", q, "x")
    with pytest.raises(ValueError, match="刷新"):
        life.background(store, sid, "", q)
    turn = store._begin_turn_sync(sid)
    with pytest.raises(ValueError, match="等待"):
        life.close(store, sid, "merged", a, "x")
    with store._connect() as db:
        db.execute("UPDATE turns SET status='completed' WHERE id=?", (turn["id"],))
    life.close(store, sid, "merged", a, "拓扑学证明", "遗留")
    assert "遗留" in life.background(store, main, "拓扑")
    assert "遗留" not in life.background(store, main, "英语写作")
    assert len(store._get_messages_sync(main)) == 2
    with pytest.raises(ValueError):
        store._begin_turn_sync(sid)
    resumed = life.fork(store, sid, "再看")["session_id"]
    assert "answer" in life.background(store, resumed, "")
    life.close(store, resumed, "abandoned", None)
    assert life.graph(store)["lines"][-1]["state"] == "abandoned"


def test_switch(store):
    sid = life.graph(store, True)["main"]
    q = store._add_message_sync(sid, "user", "a")
    a = store._add_message_sync(sid, "assistant", "b")
    tail = store._add_message_sync(sid, "user", "c")
    b = store._add_message_sync(sid, "assistant", "d", parent_message_id=q)
    assert life.history(store, sid)["head"] == b
    assert life.version(store, sid, b, a)["head"] == tail
    assert [i["id"] for i in store._get_messages_for_context_sync(sid)] == [q, a, tail]
    assert life.history(store, sid)["items"][1]["variants"] == [a, b]
    store._delete_turn_by_message_sync(sid, tail)
    assert life.history(store, sid)["head"] == a


@pytest.mark.asyncio
async def test_ten_thousand_and_jump(store):
    sid = life.graph(store, True)["main"]
    n = 12000
    with store._connect() as db:
        db.executemany(
            "INSERT INTO messages(id,session_id,role,content,created_at,parent_message_id) VALUES(?,?,?,?,?,?)",
            (
                (i, sid, "user" if i % 2 else "assistant", f"example #{i}", i, i - 1 or None)
                for i in range(1, n + 1)
            ),
        )
        life.rebuild(db, sid)
    start = time.perf_counter()
    data = await store.get_session_with_messages(sid)
    elapsed = time.perf_counter() - start
    assert len(data["messages"]) == 40
    assert data["messages"][0]["id"] == n - 39
    assert data["lifelong_head"] == n
    assert len(await store.get_messages_for_context(sid, n)) == 160
    page = life.history(store, sid, query="#127")
    assert page["target"] == 127
    assert page["head"] == n
    prev = life.history(store, sid, before=page["items"][0]["id"])
    assert prev["items"][-1]["id"] == page["items"][0]["id"] - 1
    assert life.history(store, sid, date=345)["target"] == 345
    print(f"12000: {elapsed:.3f}s, {len(json.dumps(data))} bytes")
    assert len(json.dumps(data)) < 50000
    next_id = store._add_message_sync(sid, "user", "latest")
    assert life.history(store, sid, target=1)["head"] == next_id
    assert life.history(store, sid)["items"][-1]["parent_message_id"] == n
