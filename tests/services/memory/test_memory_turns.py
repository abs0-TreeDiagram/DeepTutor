"""Per-turn identity and isolation of unshared topics in account memory."""

from __future__ import annotations

import asyncio
from contextlib import closing
import sqlite3

import pytest

from deeptutor.services.memory import paths, store
from deeptutor.services.memory.consolidator.modes import update
from deeptutor.services.memory.consolidator.modes.update import _increment
from deeptutor.services.memory.snapshot import adapters


def test_old_session_refs_advance_by_exchange_without_breaking_citations(tmp_path, monkeypatch):
    db = tmp_path / "chat.db"
    monkeypatch.setattr(adapters, "_iter_chat_dbs", lambda: [("ws:a:", db)])
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
            CREATE TABLE sessions(id TEXT,title TEXT,preferences_json TEXT,updated_at REAL,deleted_at REAL);
            CREATE TABLE messages(id INTEGER,session_id TEXT,parent_message_id INTEGER,
                                  role TEXT,created_at REAL,content TEXT,metadata_json TEXT);
            INSERT INTO sessions VALUES
                ('s','test','{"selected_branches":{"1":2}}',101,NULL),
                ('b','private','{"lifelong_kind":"branch","lifelong_state":"open"}',105,NULL),
                ('a','archived','{"archived":true}',107,NULL),
                ('d','gone','{}',108,109);
            INSERT INTO messages VALUES
                (1,'s',NULL,'user',100,'first question','{}'),
                (2,'s',1,'assistant',101,'correct version','{}'),
                (3,'s',1,'assistant',102,'alternative','{}'),
                (4,'b',NULL,'user',103,'unshared','{}'),
                (5,'b',4,'assistant',104,'response','{}');
        """)
    entities = adapters.read_chat_entities()
    assert [item.id for item in entities] == ["ws:a:s"]
    assert "turn_offsets" not in str(entities[0].to_dict())
    assert [item.id for item in adapters.probe_chat_entities()] == ["ws:a:s"]
    new, markers = _increment("chat", entities, set(), None)
    assert "correct version" in new[0].content and "alternative" not in new[0].content
    assert not _increment("chat", entities, markers, None)[0]
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
            INSERT INTO messages VALUES
                (6,'s',2,'user',110,'second question','{}'),
                (7,'s',6,'assistant',111,'fresh answer','{}'),
                (8,'s',7,'user',112,'task','{"cron_job_id":"123"}'),
                (9,'s',8,'assistant',113,'cron result','{}'),
                (10,'s',9,'user',114,'waiting','{}');
        """)
    entities = adapters.read_chat_entities()
    new, advanced = _increment("chat", entities, markers, None)
    assert new[0].id == "ws:a:s"
    assert new[0].content == "### user\nsecond question\n\n### assistant\nfresh answer"
    assert not _increment("chat", entities, advanced, None)[0]
    converted, _ = _increment("chat", entities, {"chat:ws:a:s"}, adapters._iso(105))
    assert converted[0].content == new[0].content
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE sessions SET preferences_json='{}' WHERE id='s'")
        conn.execute("UPDATE messages SET content='revised answer' WHERE id=7")
    changed, _ = _increment("chat", adapters.read_chat_entities(), advanced, None)
    assert "revised answer" in changed[0].content and "first question" not in changed[0].content


@pytest.mark.asyncio
async def test_l2_updates_only_new_exchanges_even_after_an_empty_extraction(tmp_path, monkeypatch):
    from deeptutor.services.memory.settings import DedupSettings, MemorySettings, MergeSettings
    from deeptutor.services.memory.snapshot.entity import Entity

    monkeypatch.setattr(paths, "memory_root", lambda: tmp_path)
    settings = MemorySettings(
        dedup=DedupSettings(auto_after_update=False),
        merge=MergeSettings(auto_after_update=False),
    )
    monkeypatch.setattr(update, "load_memory_settings", lambda: settings)
    entity = Entity("session", "topic", "", "old question", turn_offsets=[("first", "", 0, 12)])
    monkeypatch.setattr(update.snap, "read_snapshot", lambda surface: [entity])
    prompts = []

    async def call(**kwargs):
        prompts.append(kwargs["user_prompt"])
        return '{"facts":[]}'

    monkeypatch.setattr(update, "call_llm", call)
    await update.run_update("L2", "chat")
    assert (await update.run_update("L2", "chat")).no_new_input
    entity.content += "\n\nnew question"
    entity.turn_offsets.append(("second", "", 14, len(entity.content)))
    await update.run_update("L2", "chat")
    assert len(prompts) == 2 and "new question" in prompts[1] and "old question" not in prompts[1]
    assert "chat:session" in prompts[1] and "turn_offsets" not in prompts[1]


@pytest.mark.asyncio
async def test_private_branch_blocks_direct_memory_writes_without_affecting_parallel_turns(
    monkeypatch,
):
    recorded = []

    async def append(event):
        recorded.append(event)

    monkeypatch.setattr(store.trace, "append", append)
    memory = store.MemoryStore()

    async def branch():
        with store.private_memory_turn():
            await asyncio.sleep(0)
            await memory.emit("private")
            result = await memory.write_preference(op="add", text="private", trace_id="unused")
            assert not result.accepted
        await memory.emit("restored")

    await asyncio.gather(branch(), memory.emit("public"))
    assert recorded == ["public", "restored"]
