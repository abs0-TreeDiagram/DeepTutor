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
    async def answer(system, inputs, *, selection=None):
        assert selection is None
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


def test_interview_model_persists_and_does_not_change_history_import(client, tmp_path, monkeypatch):
    from deeptutor.multi_user import model_access
    from deeptutor.services.llm import factory
    from deeptutor.services.model_selection import runtime

    prepare(tmp_path / "chat.db")
    choice = {"profile_id": "private", "model_id": "interview"}
    catalog = {"active": None, "options": [{**choice, "model": "example"}]}
    monkeypatch.setattr(model_access, "allowed_llm_options", lambda: catalog)
    calls = []
    config = object()

    def resolve(selection):
        assert selection == choice
        return config

    async def chosen(actual, prompt, system_prompt, **kwargs):
        assert actual is config and system_prompt == forest.INTERVIEW
        assert "profile_id" not in prompt
        calls.append(("chosen", json.loads(prompt)["message"]))
        return json.dumps({"reply": "可以直接使用吗？", "changes": [], "follow_up": "scope"})

    async def default(prompt, system_prompt, **kwargs):
        calls.append(("default", system_prompt))
        return json.dumps({"reply": "好的", "changes": []})

    monkeypatch.setattr(runtime, "resolve_llm_config_for_selection", resolve)
    monkeypatch.setattr(factory, "complete_with_config", chosen)
    monkeypatch.setattr(factory, "complete", default)
    assert client.get("/forest").json()["interview_model"] is None
    state = send(client, "set_interview_model", llm_selection=choice)
    assert not calls and not state["conversation"]
    assert client.get("/forest").json()["interview_model"] == choice
    assert "interview_model" not in forest_model.recall()
    send(client, "chat", message="学过分析")
    send(client, "organize")
    previous = send(client, "chat", message="可直接使用")
    reset = send(client, "set_interview_model", llm_selection=None)
    assert reset["interview_model"] is None
    assert reset["conversation"] == previous["conversation"] and reset["follow_up"] == "scope"
    send(client, "chat", message="新的补充")
    assert calls == [
        ("chosen", "学过分析"),
        ("default", forest.ORGANIZE),
        ("chosen", "可直接使用"),
        ("default", forest.INTERVIEW),
    ]


def test_unavailable_interview_model_cannot_fall_back_or_change_records(client, monkeypatch):
    from deeptutor.multi_user import model_access
    from deeptutor.services.llm import factory

    choice = {"profile_id": "p", "model_id": "m"}
    options = [choice]
    monkeypatch.setattr(model_access, "allowed_llm_options", lambda: {"options": options})
    monkeypatch.setattr(factory, "complete", lambda *a, **kw: pytest.fail("unexpected fallback"))
    state = send(client, "set_interview_model", llm_selection=choice)
    for invalid in [{}, "m", {**choice, "api_key": "ignored"}, {**choice, "profile_id": "other"}]:
        send(client, "set_interview_model", 422, llm_selection=invalid)
    options.clear()
    assert "重新选择" in send(client, "chat", 422, message="私人信息")["detail"]
    assert client.get("/forest").json() == state
    assert send(client, "set_interview_model", llm_selection=None)["interview_model"] is None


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


def test_regeneration_cannot_reassign_or_duplicate_a_confirmed_footprint(
    client, tmp_path, monkeypatch
):
    db = tmp_path / "chat.db"
    prepare(db)

    async def answer(system, inputs):
        return {
            "changes": [dict(type="activity", source="1", path=["数学", "分析"], text="讨论极限")]
        }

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
        return {
            "changes": [dict(type="activity", source="1", path=["数学", "分析"], text="讨论极限")]
        }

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


def _activities(inputs, text="讨论极限"):
    return {
        "changes": [
            dict(type="activity", source=i, path=["数学", "分析"], text=text)
            for i in inputs["turns"]
        ]
    }


def test_confirmed_layers_project_only_approved_data_and_one_entry_per_topic(
    client, tmp_path, monkeypatch
):
    prepare(tmp_path / "chat.db")
    first = send(client, "create_node", name="分析", region="数学", self_report="熟悉极限")
    topic = first["nodes"][0]["topic_id"]
    send(client, "create_node", name="分析", region="应用", topic_id=topic)
    send(client, "update_profile", kind="personal", text="个人资料")

    async def propose(system, inputs, *, selection=None):
        if "turns" in inputs:
            return _activities(inputs)
        return dict(reply="待确认", changes=[dict(type="profile", kind="habit", text="草案")])

    monkeypatch.setattr(forest, "_generate", propose)
    send(client, "chat", message="私密对话")
    send(client, "organize")
    assert client.get("/forest/layers").json() == {"L2": 0, "L3": 2}
    send(client, "confirm", scope="history")
    assert client.get("/forest/layers").json() == {"L2": 2, "L3": 2}
    l2 = client.get("/forest/layers?layer=L2&offset=1").json()
    assert l2["total"] == 2 and len(l2["rows"]) == 1
    assert l2["rows"][0]["node_id"] == first["nodes"][0]["id"]
    assert client.get("/forest/source/" + l2["rows"][0]["id"]).status_code == 200
    l3 = client.get("/forest/layers?layer=L3").json()
    assert "草案" not in str(l3) and "私密对话" not in str(l3)
    assert not l3["rows"][0]["enabled"] and "at" not in l3["rows"][1]
    assert client.get("/forest/layers?layer=L3&query=极限").json()["total"] == 1


def test_selection_and_marks_are_reviewed_on_the_original_turn(client, tmp_path, monkeypatch):
    db = tmp_path / "chat.db"
    prepare(db)
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute(
            "UPDATE sessions SET preferences_json=? WHERE id='s'",
            (json.dumps(dict(selected_branches={"10": "11"})),),
        )
        conn.execute(
            "UPDATE messages SET metadata_json=? WHERE id=11",
            (json.dumps(dict(read_ranges=[dict(state="confused", quote="极限定义")])),),
        )

    async def propose(system, inputs):
        return _activities(inputs, text="极限定义尚有疑问")

    monkeypatch.setattr(forest, "_generate", propose)
    rows = forest_history.scan({"query": "极限定义"})
    assert len(rows) == 1 and "confused" in next(iter(rows.values()))[3]
    send(client, "organize", query="极限定义")
    state = send(client, "confirm")
    entry = state["activities"][0]
    assert entry["at"] == 101 and entry["reply_id"] == "11"
    assert "signature" not in entry
    assert "极限定义尚有疑问" in forest.tutor_context("极限")
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE messages SET metadata_json='{}' WHERE id=11")
    assert "极限定义尚有疑问" not in forest.tutor_context("极限")
    assert client.get("/forest/source/" + entry["id"]).status_code == 404
    assert send(client, "verify")["activities"][0]["stale"]
    assert not send(client, "reopen_activity", id=entry["id"])["activities"]
    assert send(client, "organize", query="s 回复")["draft"]
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("UPDATE messages SET content='原文更正' WHERE id=11")
    send(client, "confirm", 409)
    assert send(client, "verify")["draft"][0]["stale"]
    send(client, "discard", index=0)
    assert send(client, "organize", query="原文更正")["draft"]


def test_branch_is_private_with_side_chat_until_merge_and_uses_visible_path(client, tmp_path):
    db = tmp_path / "chat.db"
    prepare(db)
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.executescript("""
        CREATE TABLE lifelong_path(session_id TEXT,pos INTEGER,message_id INTEGER);
        INSERT INTO lifelong_path VALUES ('s',1,10),('s',2,11);
        UPDATE sessions SET preferences_json='{"lifelong_kind":"branch","lifelong_state":"open"}'
        WHERE id='s';
        """)
    assert not forest_history.scan()
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute(
            "UPDATE sessions SET preferences_json=json_set(preferences_json,'$.lifelong_state','abandoned') WHERE id='s'"
        )
    assert not forest_history.scan()
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute(
            "UPDATE sessions SET preferences_json=json_set(preferences_json,'$.lifelong_state','merged') WHERE id='s'"
        )
    rows = forest_history.scan()
    assert {row[2] for row in rows.values()} == {"s 回复", "side 回复"}
    assert {row[0]["at"] for row in rows.values()} == {101, 102}
    seen = [key.split(".")[0] for key in rows]
    assert not forest_history.scan(seen=seen)
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("""UPDATE messages SET metadata_json='{"cron_job_id":"job"}' WHERE id=20""")
        conn.executescript("""
        CREATE TABLE turns(session_id TEXT,assistant_message_id INTEGER,status TEXT);
        INSERT INTO turns VALUES ('s',11,'failed');
        """)
    assert not forest_history.scan()


def test_scope_consent_editing_and_history_review_are_separate(client, tmp_path, monkeypatch):
    prepare(tmp_path / "chat.db")
    calls = []

    async def propose(system, inputs, *, selection=None):
        if "turns" in inputs:
            return _activities(inputs)
        assert "不要考核" in system and "依测度收敛" in system
        assert "讨论极限" not in str(inputs)
        calls.append(inputs)
        if len(calls) == 1:
            return dict(
                reply="是否愿意细分熟悉范围？",
                follow_up="offer",
                changes=[dict(type="background", path=["数学", "分析"], text="学过分析")],
            )
        return dict(reply="以后可以直接使用依测度收敛的定义吗？", follow_up="scope", changes=[])

    monkeypatch.setattr(forest, "_generate", propose)
    assert send(client, "chat", message="学过分析")["follow_up"] == "offer"
    send(client, "organize")
    assert send(client, "chat", message="愿意细分")["follow_up"] == "scope"
    assert len(calls[1]["draft"]) == 1
    assert not send(client, "finish_scope")["follow_up"]
    assert len(calls) == 2
    send(client, "edit_draft", index=0, text="熟悉实分析")
    assert not forest.tutor_context("实分析")
    state = send(client, "confirm", scope="interview")
    assert not state["activities"] and state["nodes"][0]["self_report"] == "熟悉实分析"
    assert state["maintenance"]["queued"] == 2 and len(state["draft"]) == 2
    assert "讨论极限" not in forest.tutor_context("极限")
    send(client, "edit_draft", index=0, text="讨论函数极限")
    state = send(client, "confirm", scope="history")
    assert len(state["activities"]) == 2
    assert state["maintenance"]["processed"] == 2 and state["maintenance"]["queued"] == 0
    assert "讨论函数极限" in forest.tutor_context("函数极限")
    other = send(client, "create_node", name="拓扑", region="数学", self_report="熟悉紧致性")
    send(
        client, "link", from_id=other["nodes"][1]["id"], to_id=other["nodes"][0]["id"], label="应用"
    )
    assert "熟悉实分析" in forest.tutor_context("紧致性")
    send(client, "settings", settings={"background": False})
    assert not forest.tutor_context("紧致性")


@pytest.mark.asyncio
async def test_idle_batches_queue_behind_drafts_and_report_failures(tmp_path, monkeypatch):
    db = tmp_path / "chat.db"
    prepare(db)
    monkeypatch.setattr(forest_model, "memory_root", lambda: tmp_path / "memory")
    monkeypatch.setattr(forest_history, "_iter_chat_dbs", lambda: [("", db)])
    state = forest_model.read()
    state["settings"]["auto"] = True
    state["auto_since"] = 0
    forest_model.save(state)
    with closing(sqlite3.connect(db)) as conn, conn:
        parent = 12
        for i in range(40):
            mid = 1000 + i * 2
            conn.execute(
                "INSERT INTO messages VALUES(?,'s',?,'user',?,'题目','{}')", (mid, parent, 200 + i)
            )
            conn.execute(
                "INSERT INTO messages VALUES(?,'s',?,'assistant',?,'回答','{}')",
                (mid + 1, mid, 200 + i),
            )
            parent = mid + 1

    async def broken(system, inputs):
        raise RuntimeError("secret-model-error")

    monkeypatch.setattr(forest, "_generate", broken)
    await forest._idle_batches()
    state = forest_model.read()
    assert not state["processed"] and not state["pending"]
    assert state["maintenance"]["error"] and "secret" not in str(state)

    async def propose(system, inputs):
        return _activities(inputs)

    monkeypatch.setattr(forest, "_generate", propose)
    await forest._idle_batches()
    state = forest_model.read()
    assert not state["maintenance"]["error"]
    assert state["has_more"] and len(state["pending"]) == 36
    assert not state["activities"] and not state["nodes"]
    await forest._idle_batches()
    state = forest_model.read()
    assert len(state["pending"]) == 42 and not state["has_more"]
    result = await forest.operate(dict(action="confirm", revision=state["revision"]))
    assert len(result["activities"]) == 42
    assert len(set(forest_model.read()["processed"])) == 42
