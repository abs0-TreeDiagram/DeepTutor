"""Selected excerpts stay separate from sessions, and reviews are incremental."""

import asyncio
from datetime import datetime
import json
from pathlib import Path
import sqlite3
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import teaching_feedback as api
from deeptutor.services import feedback_review as review
from deeptutor.services import teaching_feedback as feedback

QUOTE = r"$\partial_u x$"
BODY = {"session": "s", "message": "7", "quote": QUOTE, "rating": "good"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    source = tmp_path / "chat.sqlite3"
    metadata = {
        "request_snapshot": {
            "masteryPathId": "geometry",
            "masterySessionMode": "learn",
            "masteryPoints": [{"name": "derivative"}],
            "attachments": [{"content": "attachment secret"}],
        }
    }
    reply = {"model_turn": {"system": "system secret", "route": {"model": "tutor"}}}
    with sqlite3.connect(source) as db:
        db.execute(
            "CREATE TABLE messages(session_id, id INTEGER PRIMARY KEY, parent_message_id, "
            "role, content, metadata_json)"
        )
        db.executemany(
            "INSERT INTO messages VALUES('s',?,?,?,?,?)",
            [
                (1, None, "user", "earlier", ""),
                (2, 1, "assistant", "prior", "{}"),
                (3, 2, "user", "discarded", ""),
                (4, 3, "assistant", "discarded", ""),
                (5, 2, "user", "current", json.dumps(metadata)),
                (6, 5, "assistant", "discarded", ""),
                (7, 5, "assistant", "Answer " + QUOTE, json.dumps(reply)),
            ],
        )

    async def session(name):
        return name == "s"

    store = SimpleNamespace(get_session=session, db_path=source)
    monkeypatch.setattr(api, "get_session_store", lambda: store)
    monkeypatch.setattr(feedback, "database", lambda: tmp_path / "feedback.sqlite3")
    app = FastAPI()
    app.include_router(api.router, prefix="/feedback")
    with TestClient(app) as client:
        yield client


def test_capture_preserves_original_branch_and_formula_without_private_context(client):
    assert client.post("/feedback", json={**BODY, "message": "5"}).status_code == 404
    assert client.post("/feedback", json={**BODY, "session": "x"}).status_code == 404
    assert client.post("/feedback", json={**BODY, "quote": "  "}).status_code == 422
    assert client.post("/feedback", json=BODY).json() == {"id": 1, "previous": None, "reason": ""}
    assert client.post("/feedback", json=BODY).json()["previous"] == "good"
    page = client.get("/feedback").json()
    assert (page["total"], page["pending"], page["enabled"]) == (1, 1, False)
    sample = client.get("/feedback/1").json()
    assert sample["quote"] == QUOTE
    snap = sample["snapshot"]
    assert snap["reply"] == "Answer " + QUOTE
    assert snap["question"] == "current"
    assert [item["text"] for item in snap["prior"]] == ["earlier", "prior"]
    assert (snap["course"], snap["stage"], snap["points"]) == ("geometry", "learn", ["derivative"])
    assert snap["model"] == "tutor" and len(snap["prompt"]) == 12
    assert "secret" not in str(sample)
    assert client.patch("/feedback/1", json={"reason": "  clear  "}).status_code == 200
    assert client.post("/feedback", json={**BODY, "rating": "bad"}).json() == {
        "id": 1,
        "reason": "clear",
        "previous": "good",
    }
    assert client.delete("/feedback/1").status_code == 200
    assert client.get("/feedback/1").status_code == 404
    assert client.get("/feedback").json()["total"] == 0


def test_only_admin_may_enable_or_invoke_local_codex(client, monkeypatch):
    monkeypatch.setattr(api, "get_current_user", lambda: SimpleNamespace(is_admin=False))
    assert client.get("/feedback").json()["can_review"] is False
    assert client.put("/feedback/schedule", json={"enabled": True}).status_code == 403
    assert client.post("/feedback/review").status_code == 403
    assert client.post("/feedback", json=BODY).status_code == 200


def test_restart_catches_up_once_without_reading_later_samples(client, monkeypatch):
    path = feedback.database()
    due = review.night(datetime(2030, 1, 2, 23, 30))
    assert review.night(datetime(2030, 1, 3, 18)) == due
    assert review.night(datetime(2030, 1, 2, 23, 29)) == due - 1
    assert client.post("/feedback/review").json() == {"started": False}
    client.post("/feedback", json=BODY)
    assert review._claim(path, due) is None
    assert client.put("/feedback/schedule", json={"enabled": True}).status_code == 200
    client.post("/feedback", json={**BODY, "quote": "Answer"})
    with feedback.transaction(path) as db:
        db.execute("UPDATE samples SET created=1 WHERE id=1")
        db.execute(
            "UPDATE samples SET created=? WHERE id=2",
            (datetime(2030, 1, 2, 23, 31).timestamp(),),
        )
    claim = review._claim(path, due)
    assert claim and not review._claim(path, due)
    assert not review._claim(path, None)
    calls = []

    async def analyze(payload):
        calls.append(payload)
        return "Report"

    monkeypatch.setattr(review, "_codex_review", analyze)
    asyncio.run(review._review(path, due, claim))
    assert not review._claim(path, due)
    assert [s["id"] for s in calls[0]["new"]] == [1]
    assert calls[0]["new"][0]["excerpt"] == QUOTE
    assert "secret" not in str(calls)
    assert not calls[0]["previous"]
    asyncio.run(review._review(path, due + 1, review._claim(path, due + 1)))
    assert [s["id"] for s in calls[1]["new"]] == [2]
    assert [s["id"] for s in calls[1]["previous"]] == [1]
    page = client.get("/feedback").json()
    assert page["pending"] == 0 and page["reports"][0]["evidence"] == [2, 1]
    assert review._claim(path, due + 2) is None
    assert client.patch("/feedback/1", json={"reason": "new explanation"}).status_code == 200
    page = client.get("/feedback").json()
    assert page["pending"] == 2 and not page["reports"]


def test_shutdown_interruption_keeps_nightly_review_due(client, monkeypatch):
    path = feedback.database()
    client.post("/feedback", json=BODY)
    feedback.set_schedule(path, True)

    async def exercise():
        started = asyncio.Event()

        async def hold(_payload):
            started.set()
            await asyncio.Event().wait()

        due = datetime.now().date().toordinal() + 1
        monkeypatch.setattr(review, "_codex_review", hold)
        assert await review.launch(path, due)
        await asyncio.wait_for(started.wait(), timeout=3)
        await review.FeedbackScheduler().stop()
        assert review._claim(path, due)

    asyncio.run(exercise())


def test_failure_and_concurrent_withdrawal_do_not_publish_a_report(client, monkeypatch):
    path = feedback.database()
    client.post("/feedback", json=BODY)

    async def failed(_payload):
        raise RuntimeError("model error secret")

    monkeypatch.setattr(review, "_codex_review", failed)
    asyncio.run(review._review(path, None, review._claim(path, None)))
    page = client.get("/feedback").json()
    assert page["error"] and "secret" not in page["error"]
    assert not page["running"] and page["pending"] == 1
    claim = review._claim(path, None)
    client.delete("/feedback/1")
    review._finish(path, None, claim, "stale", "")
    assert not client.get("/feedback").json()["reports"]


def test_codex_uses_read_only_ephemeral_work_directory(monkeypatch):
    from deeptutor.learning import tutorial_writer
    from deeptutor.services.subagent import config

    dirs = []

    async def consult(prompt, *, cwd, on_event, config):
        dirs.append(Path(cwd))
        payload = json.loads((Path(cwd) / "feedback.json").read_text(encoding="utf8"))
        assert payload == {"new": [QUOTE]}
        assert QUOTE not in prompt
        assert config.sandbox == "read-only" and config.approval == "never"
        assert config.ephemeral and not config.network_access
        assert "mcp_servers={}" in config.extra_args
        return SimpleNamespace(success=True, final_text=" report ")

    monkeypatch.setattr(tutorial_writer, "_codex", lambda: SimpleNamespace(consult=consult))
    monkeypatch.setattr(
        config,
        "load_subagent_settings",
        lambda: SimpleNamespace(backend=lambda _: config.BackendConfig(sandbox="bypass")),
    )
    assert asyncio.run(review._codex_review({"new": [QUOTE]})) == "report"
    assert not dirs[0].exists()
