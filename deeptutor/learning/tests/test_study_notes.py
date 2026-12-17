import asyncio
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import mastery_path
from deeptutor.learning.models import KnowledgePoint, LearningModule, LearningProgress, TopicMetadata
from deeptutor.learning.storage import LearningStore
from deeptutor.services import session
from deeptutor.services.session.sqlite_store import SQLiteSessionStore


@pytest.fixture
def notebook(tmp_path, monkeypatch):
    db = LearningStore(tmp_path / "mastery")
    messages = SQLiteSessionStore(db_path=tmp_path / "session.db")
    sid = asyncio.run(messages.create_session())["id"]
    mid = asyncio.run(messages.add_message(sid, role="assistant", content="$K$ is curvature"))
    point = KnowledgePoint(id="kp", name="曲率", module_id="m", type="memory")
    db.save(LearningProgress(
        book_id="course", name="几何",
        modules=[LearningModule(id="m", name="曲面", order=0, knowledge_points=[point])],
    ))
    db.put_topic(TopicMetadata(path_id="course", goal="几何"), [])
    db.bind_session("course", sid)
    monkeypatch.setattr(mastery_path, "LearningStore", lambda: db)
    monkeypatch.setattr(session, "get_session_store", lambda: messages)
    app = FastAPI()
    app.include_router(mastery_path.router)
    data = dict(id=str(uuid4()), course="course", point="kp", style="yellow",
                session=sid, message=str(mid), sourceCourse="course", quote="$K$", markdown="$K$",
                suffix=" is curvature")
    with TestClient(app) as client:
        yield client, data, db, messages


def test_edit_delete_conflict_and_unassigned(notebook):
    client, _, db, _ = notebook
    body = dict(id=str(uuid4()), title="独立", body="**公式**")
    note = client.post("/notes", json=body).json()
    assert note["updated"] and note["body"] == body["body"]
    changed = client.post("/notes", json={**note, "body": "已编辑", "course": "course", "point": "kp"})
    assert changed.status_code == 200
    assert client.post("/notes", json=note).status_code == 409
    assert client.delete(f"/notes/{note['id']}?updated={note['updated']}").status_code == 409
    assert client.delete(f"/notes/{note['id']}?updated={changed.json()['updated']}").status_code == 200
    assert not client.get("/notes").json()["entries"]


@pytest.mark.parametrize("operation", ["regenerate", "delete_session", "delete_message"])
def test_excerpt_survives_source_loss(notebook, operation):
    client, data, db, messages = notebook
    saved = client.post("/notes", json=data)
    assert saved.status_code == 200
    row = saved.json()
    assert row["origin"] == "几何 / 曲面 / 曲率"
    assert client.get("/notes").json()["entries"] == [row]
    if operation == "delete_session":
        asyncio.run(messages.delete_session(row["session"]))
    elif operation == "regenerate":
        asyncio.run(messages.add_message(row["session"], "assistant", "replacement",
                                         replace_assistant_message_id=int(row["message"])))
    else:
        asyncio.run(messages.delete_message(int(row["message"])))
    updated = client.get("/notes").json()["entries"][0]
    assert not updated["session"] and not updated["message"]
    assert updated["suffix"] == updated["prefix"] == ""
    assert client.get("/notes").json()["entries"][0] == updated
    assert updated["quote"] == row["quote"] and updated["origin"] == row["origin"]
    assert not client.get("/notes", params={"session": row["session"]}).json()["entries"]


def test_remove_point_never_rebinds_a_same_name_replacement(notebook):
    client, data, db, _ = notebook
    saved = client.post("/notes", json=data).json()
    with db.transaction("course") as tx:
        tx.progress.modules[0].knowledge_points[0].id = "new"
        tx.touch()
    result = client.get("/notes").json()
    assert result["entries"][0]["point"] == ""
    assert result["entries"][0]["session"] == saved["session"]
    assert result["catalog"][0]["points"][0]["id"] == "new"
    assert client.post("/notes", json=saved).status_code == 409


@pytest.mark.parametrize("purge", [True, False])
@pytest.mark.parametrize("archived", [True, False])
def test_delete_only_selected_course(notebook, archived, purge):
    client, data, db, _ = notebook
    assert client.post("/notes", json=data).status_code == 200
    if archived:
        db.set_topic_status("course", "archived", expected_revision=db.load("course").version)
    assert client.post("/notes", json=dict(id=str(uuid4()), body="保留")).status_code == 200
    assert client.delete("/progress/course", params=dict(
        allow_archived=archived, delete_notes=purge,
    )).status_code == 200
    result = client.get("/notes").json()
    assert not result["catalog"]
    assert len(result["entries"]) == (1 if purge else 2)
    assert all(not n["course"] and not n["point"] and not n["session"] for n in result["entries"])
    assert all(not n["prefix"] and not n["suffix"] for n in result["entries"])
    assert any(n["body"] == "保留" for n in result["entries"])


def test_reassigned_excerpt_survives_explicit_purge_of_its_source(notebook):
    client, data, _, _ = notebook
    saved = client.post("/notes", json=data).json()
    moved = client.post("/notes", json={**saved, "course": "", "point": "", "body": "自记"}).json()
    assert moved["origin"] == saved["origin"]
    assert moved["message"] == data["message"]
    assert client.delete("/progress/course?delete_notes=true").status_code == 200
    kept = client.get("/notes").json()["entries"][0]
    assert kept["origin"] == saved["origin"] and kept["quote"] == saved["quote"]
    assert kept["body"] == "自记" and not kept["session"] and not kept["suffix"]
    assert client.post("/notes", json={**kept, "style": "plain"}).status_code == 200


def test_reject_learner_messages_and_malformed_marks(notebook):
    client, data, _, messages = notebook
    user_id = asyncio.run(messages.add_message(data["session"], role="user", content="回答"))
    assert client.post("/notes", json={**data, "message": str(user_id)}).status_code == 409
    assert client.post("/notes", json={**data, "style": "purple"}).status_code == 422
    assert client.post("/notes", json={**data, "quote": ""}).status_code == 422
    assert client.get("/notes").json()["entries"] == []
