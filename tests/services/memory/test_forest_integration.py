from __future__ import annotations

from contextlib import closing
import json
import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers.memory import router
from deeptutor.services.memory import forest, forest_history, forest_model


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(forest_model, "memory_root", lambda: tmp_path / "memory")
    monkeypatch.setattr(forest_history, "_iter_chat_dbs", lambda: [("", tmp_path / "chat.db")])
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        yield client


def send(client, action, code=200, **body):
    revision = client.get("/forest").json()["revision"]
    response = client.post("/forest", json=dict(revision=revision, action=action, **body))
    assert response.status_code == code, response.text
    return response.json()


def prepare(db):
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
        CREATE TABLE sessions(id TEXT,title TEXT,preferences_json TEXT,updated_at REAL,deleted_at REAL);
        CREATE TABLE messages(id INTEGER,session_id TEXT,parent_message_id INTEGER,role TEXT,
                              created_at REAL,content TEXT,metadata_json TEXT);
        CREATE TABLE assessment_attempts(session_id TEXT,turn_id TEXT,result TEXT,knowledge_point_id TEXT,
                                         assessment_json TEXT);
        """)
        for i, (sid, prefs) in enumerate(
            [
                ("s", {"capability": "chat"}),
                ("side", {"session_kind": "selection_tutor", "parent_session_id": "s"}),
                ("arch", {"archived": True}),
                ("dead", {}),
                ("lost", {"session_kind": "selection_tutor", "parent_session_id": "dead"}),
                ("old", {"capability": "mastery_path", "mastery_path_id": "gone"}),
                ("kb", {"capability": "deep_research"}),
                ("study", {"capability": "mastery_path", "mastery_path_id": "p"}),
            ],
            1,
        ):
            conn.execute(
                "INSERT INTO sessions VALUES(?,?,?,?,?)",
                (sid, sid, json.dumps(prefs), i, 1 if sid == "dead" else None),
            )
            conn.execute(
                "INSERT INTO messages VALUES(?,?,NULL,'user',?,?,?)",
                (i * 10, sid, 100 + i, sid + " 用户", json.dumps({"turn_id": sid})),
            )
            conn.execute(
                "INSERT INTO messages VALUES(?,?,?,'assistant',?,?,?)",
                (i * 10 + 1, sid, i * 10, 100 + i, sid + " 回复", "{}"),
            )
        conn.execute("INSERT INTO messages VALUES(12,'s',10,'assistant',105,'新分支','{}')")
        conn.execute(
            "INSERT INTO assessment_attempts VALUES('study','study','correct','point',?)",
            (json.dumps({"question": "收敛性"}),),
        )


def test_interview_consent_and_undo(client, monkeypatch):
    async def answer(system, inputs):
        assert "turns" not in inputs
        return {
            "reply": "是否保留？",
            "changes": [
                {"type": "background", "path": ["数学", "分析"], "text": "学过实分析"},
                {"type": "profile", "kind": "personal", "text": "数学专业"},
                {"type": "profile", "kind": "preference", "text": "先给例子"},
                {"type": "profile", "kind": "habit", "text": "午后练习"},
            ],
        }

    monkeypatch.setattr(forest, "_generate", answer)
    state = send(client, "chat", message="管理对话原文")
    assert not state["nodes"] and len(state["draft"]) == 4
    assert not forest.tutor_context("数学分析")
    send(client, "discard", index=3)
    state = send(client, "confirm")
    assert not state["activities"] and len(state["profile"]) == 2
    context = forest.tutor_context("数学分析")
    assert "学过实分析" in context and "先给例子" in context
    assert "数学专业" not in context and "管理对话原文" not in context
    assert "先给例子" not in forest.tutor_context("数学分析", existing="先给例子")
    send(client, "settings", settings={"personal": True, "background": False, "preferences": False})
    assert "数学专业" in forest.tutor_context("数学分析")
    assert "学过实分析" not in forest.tutor_context("数学分析")
    assert not forest.tutor_context("泛函")
    assert client.post("/forest", json={"revision": 0, "action": "undo"}).status_code == 409
    assert not send(client, "undo")["nodes"]
    assert not client.get("/forest").json()["profile"]
    assert len(client.get("/forest").json()["conversation"]) == 2


def test_learning_sources_incremental_branches_and_archive(client, tmp_path, monkeypatch):
    db = tmp_path / "chat.db"
    prepare(db)
    calls = []

    async def answer(system, inputs):
        calls.append(inputs["turns"])
        return {
            "changes": [
                dict(type="activity", source=i, path=["数学", "分析"], text="讨论极限")
                for i in inputs["turns"]
            ]
        }

    monkeypatch.setattr(forest, "_generate", answer)
    send(client, "create_node", name="分析", region="数学", self_report="已知极限定义")
    assert len(send(client, "organize")["draft"]) == 2
    assert {m["assistant"] for m in calls[0].values()} == {"新分支", "side 回复"}
    state = send(client, "confirm")
    assert len(state["nodes"]) == 1 and state["nodes"][0]["self_report"] == "已知极限定义"
    assert {m["at"] for m in state["activities"]} == {101, 102}
    item = next(m for m in state["activities"] if m["session_id"] == "s")
    assert client.get("/forest/source/" + item["id"]).json()["messages"][1]["content"] == "新分支"
    assert not send(client, "organize")["draft"] and len(calls) == 1
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("INSERT INTO messages VALUES(99,'s',12,'user',120,'追加问题','{}')")
        conn.execute("INSERT INTO messages VALUES(100,'s',99,'assistant',121,'追加回答','{}')")
    assert not send(client, "organize", since=121)["draft"]
    assert not send(client, "organize", query="不存在")["draft"]
    assert len(send(client, "organize", query="追加", since=120, until=120)["draft"]) == 1
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE sessions SET deleted_at=200 WHERE id='s'")
    send(client, "confirm", 409)
    assert len(send(client, "discard")["activities"]) == 2
    assert client.get("/forest/source/" + item["id"]).status_code == 404


def test_only_active_projects_and_actual_assessments(client, tmp_path, monkeypatch):
    prepare(tmp_path / "chat.db")
    db = tmp_path / "workspace/learning/mastery/mastery.sqlite3"
    db.parent.mkdir(parents=True)
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
        CREATE TABLE mastery_topic_meta(path_id TEXT,status TEXT,goal TEXT);
        CREATE TABLE project_workspaces(path_id TEXT,kp_id TEXT,state TEXT);
        INSERT INTO mastery_topic_meta VALUES('p','active','新课程'),('gone','archived','旧课程');
        """)
        for path in ("p", "gone"):
            conn.execute(
                "INSERT INTO project_workspaces VALUES(?,?,?)",
                (
                    path,
                    "k",
                    json.dumps(
                        dict(
                            name="专题",
                            versions=[{"name": "未提交文件"}],
                            messages=[
                                dict(role="user", content="专题问题", at=142),
                                dict(role="assistant", content="专题回复", at=143),
                            ],
                        )
                    ),
                ),
            )
    rows = forest_history.scan()
    assert len(rows) == 4
    assert any("收敛性 (correct)" in r[3] for r in rows.values())
    assert "未提交文件" not in str(rows)
    assert len(forest_history.scan({"query": "专题"})) == 1


def test_history_model_cannot_author_private_details_or_fake_dates(client, tmp_path, monkeypatch):
    prepare(tmp_path / "chat.db")

    async def malicious(system, inputs):
        return {"changes": [dict(type="profile", kind="personal", text="不应保存")]}

    monkeypatch.setattr(forest, "_generate", malicious)
    send(client, "organize", 422)
    assert not forest_model.read()["processed"]
    send(client, "record_activity", 422)
    assert not forest_model.read()["activities"]


def test_failure_and_repair_preserve_interview(client, monkeypatch):
    from deeptutor.services.llm import factory

    async def fake(*a, **kw):
        return "not valid"

    monkeypatch.setattr(factory, "complete", fake)
    send(client, "chat", 422, message="a")
    assert not client.get("/forest").json()["conversation"]

    async def good(*a, **kw):
        return '```json\n{"reply":"好的","changes":[]}\n```'

    monkeypatch.setattr(factory, "complete", good)
    assert send(client, "chat", message="a")["conversation"][-1]["content"] == "好的"


def test_regeneration_cannot_reassign_or_duplicate_a_confirmed_footprint(client, tmp_path, monkeypatch):
    db = tmp_path / "chat.db"
    prepare(db)

    async def answer(system, inputs):
        return {"changes": [dict(type="activity", source="1", path=["数学", "分析"], text="讨论极限")]}

    monkeypatch.setattr(forest, "_generate", answer)
    send(client, "organize", query="新分支")
    state = send(client, "confirm")
    item = state["activities"][0]
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("INSERT INTO messages VALUES(101,'s',10,'assistant',171,'改写','{}')")
    assert not send(client, "organize", query="改写")["draft"]
    assert client.get("/forest/source/" + item["id"]).status_code == 404


@pytest.mark.asyncio
async def test_idle_maintenance_honours_opt_in_and_does_not_commit(tmp_path, monkeypatch):
    import asyncio

    monkeypatch.setattr(forest_model, "memory_root", lambda: tmp_path / "memory")
    db = tmp_path / "chat.db"
    prepare(db)
    monkeypatch.setattr(forest_history, "_iter_chat_dbs", lambda: [("", db)])
    state = forest_model.read()
    state["auto_since"] = 102
    forest_model.save(state)
    called = []

    async def answer(system, inputs):
        called.append(inputs)
        return {"changes": [dict(type="activity", source="1", path=["数学", "分析"], text="讨论极限")]}

    async def immediate(delay):
        assert delay == 90

    monkeypatch.setattr(forest, "_generate", answer)
    monkeypatch.setattr(asyncio, "sleep", immediate)
    forest.schedule_maintenance()
    await forest._tasks[str(forest_model.database())]
    assert not called
    state["settings"]["auto"] = True
    forest_model.save(state)
    forest.schedule_maintenance()
    await forest._tasks[str(forest_model.database())]
    assert len(called) == 1 and len(called[0]["turns"]) == 1
    assert forest_model.read()["pending"] and not forest_model.read()["nodes"]
    assert not forest._tasks
