from __future__ import annotations

import asyncio
import base64
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from deeptutor.api.routers import sessions as routes
from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.services.memory.learning_turns import sessions as memory_sessions
from deeptutor.services.session import SQLiteSessionStore, TurnRuntimeManager, reply_tree
from deeptutor.services.session._turn_runtime_shared import _format_side_chat_context

pytestmark = pytest.mark.asyncio


def request(root, mid, question, parent=None):
    return {
        "capability": "chat",
        "content": question,
        "language": "zh",
        "selection_tutor_context": {
            "scope": "reply_tree",
            "parent_session_id": root,
            "quoted_message_id": str(mid),
            "tree_parent_id": parent,
        },
    }


async def add(store, root, mid, question, answer, parent=None):
    payload = request(root, mid, question, parent)
    ctx = await reply_tree.prepare(store, payload)
    sid = (await store.create_session())["id"]
    await reply_tree.attach(store, sid, ctx, payload, {})
    turn = await store.create_turn(sid)
    await store.add_message(sid, "user", question)
    if answer:
        reply = await store.add_message(sid, "assistant", answer)
        await store.link_turn_message(turn["id"], reply)
        await store.update_turn_status(turn["id"], "completed")
    return sid


async def test_path_navigation_and_version_isolation(tmp_path, monkeypatch):
    store = SQLiteSessionStore(tmp_path / "tree.db")
    root = (await store.create_session())["id"]
    user = await store.add_message(root, "user", "original-question")
    a = await store.add_message(root, "assistant", "root-answer")
    other = await store.add_message(root, "assistant", "alternative", parent_message_id=user)
    await store.add_message(root, "user", "future-message")
    b = await add(store, root, a, "question-b", "answer-b")
    c = await add(store, root, a, "question-c", "answer-c", b)
    d = await add(store, root, a, "question-d", "answer-d", c)
    e = await add(store, root, a, "question-e", "answer-e", c)
    f = await add(store, root, a, "question-f", "answer-f", d)
    await add(store, root, other, "wrong-question", "wrong-version")
    ctx = await reply_tree.prepare(store, request(root, a, "again", e))
    result = await reply_tree.context(store, ctx)
    assert [m["content"] for m in result["conversation_messages"]] == [
        "original-question",
        "root-answer",
        "question-b",
        "answer-b",
        "question-c",
        "answer-c",
        "question-e",
        "answer-e",
    ]
    assert "最后一条导师回复" in _format_side_chat_context(result, "zh")
    assert "last tutor reply" in _format_side_chat_context(result, "en")
    monkeypatch.setattr(routes, "get_session_store", lambda: store)

    class Attachments:
        async def delete_session(self, sid):
            assert sid in {d, f}

    monkeypatch.setattr(routes, "get_attachment_store", Attachments)
    assert [s["id"] for s in await store.list_sessions()] == [root]
    assert not (await store.search_sessions("question-e"))["sessions"]
    assert not (await routes.list_session_threads(root))["threads"]
    with store._connect() as conn:
        assert list(memory_sessions(conn)) == [root]
    rows = (await routes.list_reply_tree(root))["nodes"]
    assert [n["id"] for n in rows if n["parent_id"] == c] == [d, e]
    assert rows[0]["status"] == "completed" and rows[0]["turn_id"]
    assert rows[0]["message_id"] == str(a) and rows[0]["question"] == "question-b"
    assert set((await routes.delete_reply_subtree(root, d))["deleted_ids"]) == {d, f}
    assert not await store.get_session(f) and await store.get_session(e)
    assert await store.get_session(root)
    with pytest.raises(HTTPException) as exc:
        await routes.delete_reply_subtree(root, d)
    assert exc.value.status_code == 404
    # Deleting a version must not affect the tree on its replacement.
    await store.delete_message(a)
    assert [n["message_id"] for n in await reply_tree.nodes(store, root)] == [str(other)]


async def test_cross_tree_and_running_turn_protection(tmp_path, monkeypatch):
    store = SQLiteSessionStore(tmp_path / "tree.db")
    root = (await store.create_session())["id"]
    root2 = (await store.create_session())["id"]
    a = await store.add_message(root, "assistant", "A")
    b = await store.add_message(root, "assistant", "B")
    c = await store.add_message(root2, "assistant", "C")
    node = await add(store, root, a, "question", "reply")
    leaf = await add(store, root, a, "pending", None, node)
    monkeypatch.setattr(routes, "get_session_store", lambda: store)
    for ids in [
        (root, b, "wrong version", node),
        (root2, c, "foreign parent", node),
        (root2, a, "foreign message"),
        (root, a, "still running", leaf),
    ]:
        with pytest.raises(RuntimeError):
            await reply_tree.prepare(store, request(*ids))
    with pytest.raises(HTTPException) as exc:
        await routes.delete_reply_subtree(root, node)
    assert exc.value.status_code == 409
    assert len(await reply_tree.nodes(store, root)) == 2
    with pytest.raises(LookupError):
        await reply_tree.delete(store, root2, node)
    with pytest.raises(RuntimeError):
        await reply_tree.attach(
            store,
            root2,
            await reply_tree.prepare(store, request(root, a, "q")),
            {"content": "q"},
            {},
        )
    assert (await store.get_session(root2))["preferences"].get("session_kind") is None


async def test_bounded_long_path_keeps_current_reply_and_anchor(tmp_path):
    store = SQLiteSessionStore(tmp_path / "tree.db")
    root = (await store.create_session())["id"]
    a = await store.add_message(root, "assistant", "original")
    parent = None
    for i in range(18):
        parent = await add(store, root, a, "q" + str(i), "a" + str(i) + "x" * 8000 + "end", parent)
    ctx = await reply_tree.prepare(store, request(root, a, "why?", parent))
    result = await reply_tree.context(store, ctx)
    text = _format_side_chat_context(result)
    assert "original" in text and "a17" + "x" * 8000 + "end" in text
    assert "[…]" in text and len(text) < 55000


@pytest.fixture
def mock_chat(tmp_path, monkeypatch):
    from deeptutor.services.path_service import PathService

    monkeypatch.setenv("DEEPTUTOR_HOME", str(tmp_path))
    monkeypatch.setattr(PathService, "_instance", PathService(workspace_root=tmp_path / "data"))
    contexts = []

    class FakeBuilder:
        def __init__(self, *args, **kwargs):
            pass

        async def build(self, **kwargs):
            return SimpleNamespace(
                conversation_history=[],
                conversation_summary="",
                context_text="",
                token_count=0,
                budget=0,
            )

    class FakeChat:
        async def handle(self, context):
            contexts.append(context)
            yield StreamEvent(
                type=StreamEventType.CONTENT,
                source="chat",
                stage="responding",
                content="mock answer",
            )
            yield StreamEvent(type=StreamEventType.DONE, source="chat")

    monkeypatch.setattr("deeptutor.services.llm.config.get_llm_config", lambda: SimpleNamespace())
    monkeypatch.setattr("deeptutor.services.session.context_builder.ContextBuilder", FakeBuilder)
    monkeypatch.setattr("deeptutor.runtime.orchestrator.ChatOrchestrator", FakeChat)
    return contexts


async def test_runtime_uses_parent_model_and_restricts_tools(tmp_path, mock_chat):
    from deeptutor.agents.loop.pipeline import AgenticLoopPipeline

    contexts = mock_chat
    store = SQLiteSessionStore(tmp_path / "tree.db")
    root = (await store.create_session())["id"]
    a = await store.add_message(root, "assistant", "main reply")
    model = {"profile_id": "test", "model_id": "math", "reasoning_effort": "low"}
    await store.update_session_preferences(root, {"llm_selection": model, "persona": "@none"})
    p = request(root, a, "why?")
    await reply_tree.prepare(store, p)
    assert p["llm_selection"] == model and p["persona"] == "@none"
    await store.update_session_preferences(
        root, {"llm_selection": {}, "reply_language_override": "zh"}
    )
    runtime = TurnRuntimeManager(store)

    async def run(parent=None):
        child, turn = await runtime.start_turn(request(root, a, "why?", parent))
        async for _event in runtime.subscribe_turn(turn["id"], after_seq=0):
            pass
        saved = await store.get_turn(turn["id"])
        assert saved["status"] == "completed", saved["error"]
        return child["id"]

    child = await run()
    assert "main reply" in contexts[0].sidebar_context
    assert contexts[0].allowed_builtin_tools == []
    assert AgenticLoopPipeline._compose_enabled_tools(None, contexts[0]) == []
    await run(child)
    assert "mock answer" in contexts[1].sidebar_context
    assert len(await reply_tree.nodes(store, root)) == 2
    with pytest.raises(RuntimeError):
        await runtime.start_turn({"session_id": child, "content": "unrelated"})


async def test_ws_acknowledgement_rejection_and_replay(tmp_path, monkeypatch, mock_chat):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from deeptutor.api.routers import auth, unified_ws
    from deeptutor.app.container import RuntimeRegistry
    from deeptutor.app.service import TurnApplicationService
    from deeptutor.runtime.coordination import MemoryCoordinator

    async def allow(_ws):
        return None

    store = SQLiteSessionStore(tmp_path / "tree.db")
    root = (await store.create_session())["id"]
    mid = await store.add_message(root, "assistant", "main reply")
    monkeypatch.setattr(auth, "ws_require_auth", allow)
    coordinator = MemoryCoordinator(lease_ttl_seconds=30)
    registry = RuntimeRegistry(coordinator, "tree-test")
    turns = TurnApplicationService(SimpleNamespace(get=lambda: store), registry, coordinator)
    app = FastAPI()
    app.state.application_container = SimpleNamespace(turns=turns)
    app.include_router(unified_ws.router)
    command = {
        "type": "start_turn",
        "protocol_version": "2.0",
        **request(root, mid, "why?"),
        "client_submission_id": "tree-first",
        "tools": [],
        "knowledge_bases": [],
        "llm_selection": None,
        "reply_language_override": None,
        "persona": "",
        "attachments": [
            {
                "type": "quote",
                "filename": "quote.md",
                "mime_type": "text/markdown",
                "base64": base64.b64encode(b"quoted passage").decode(),
            }
        ],
    }

    def exchange():
        with TestClient(app) as client:

            def ask(data):
                with client.websocket_connect("/ws") as ws:
                    ws.send_json(data)
                    start = ws.receive_json()
                    assert start["type"] == "session", start
                    assert start["turn_id"] and start["session_id"]
                    while True:
                        frame = ws.receive_json()
                        assert frame["type"] not in ("protocol_error", "error"), frame
                        if frame["type"] == "done":
                            break
                    return start

            with client.websocket_connect("/ws") as ws:
                ws.send_json(
                    {
                        "protocol_version": "2.0",
                        "type": "start_turn",
                        "client_submission_id": "stale",
                        **request(root, mid, "why?", "stale"),
                    }
                )
                assert ws.receive_json()["error_code"] == "start_turn_rejected"
            first = ask(command)
            retry = ask(command)
            resume = ask(
                {
                    "type": "subscribe_turn",
                    "turn_id": first["turn_id"],
                    "after_seq": 0,
                    "protocol_version": "2.0",
                }
            )
            assert first["turn_id"] == retry["turn_id"] == resume["turn_id"]
            return first

    first = await asyncio.to_thread(exchange)
    assert len(mock_chat) == 1
    nodes = await reply_tree.nodes(SQLiteSessionStore(store.db_path), root)
    assert len(nodes) == 1 and nodes[0]["id"] == first["session_id"]
    assert nodes[0]["turn_id"] == first["turn_id"]
    assert nodes[0]["status"] == "completed"
    next_ctx = await reply_tree.prepare(store, request(root, mid, "next", first["session_id"]))
    assert "quoted passage" in _format_side_chat_context(await reply_tree.context(store, next_ctx))
    assert [s["id"] for s in await store.list_sessions()] == [root]
