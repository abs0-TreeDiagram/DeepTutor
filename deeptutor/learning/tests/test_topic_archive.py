"""Round trips across the topic, progress, dashboard and session views."""

import time
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import dashboard, mastery_path
from deeptutor.learning import assessment
from deeptutor.learning.models import (
    KnowledgePoint,
    KnowledgeType,
    LearningModule,
    LearningProgress,
    PendingQuestion,
    TopicMetadata,
    TopicSource,
)
from deeptutor.learning.scheduler import SpacedRepetitionScheduler
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import ArchivedTopicError, LearningStore

TOPICS = "/api/mastery-paths/topics"
TOPIC = f"{TOPICS}/course"
PROGRESS = "/api/mastery-paths/progress/course"
LIBRARY = "/api/dashboard/learning-library/mastery"


@pytest.fixture
def store(tmp_path):
    db = LearningStore(tmp_path)
    kp = KnowledgePoint(id="point", name="Open sets", module_id="unit", type=KnowledgeType.MEMORY)
    progress = LearningProgress(
        book_id="course",
        name="Topology",
        modules=[LearningModule(id="unit", name="Unit", order=0, knowledge_points=[kp])],
        knowledge_types={kp.id: kp.type},
    )
    service = LearningService(db)
    for index in range(3):
        service.grade_and_record(
            progress,
            question_id=f"q{index}",
            knowledge_point_id=kp.id,
            module_id="unit",
            user_answer="4",
            expected_answer="4",
            scheduler=SpacedRepetitionScheduler(),
        )
    progress.repetition_states[kp.id].next_review_at = time.time() - 60 * 86400
    progress.review_queue = SpacedRepetitionScheduler().build_review_queue(progress)
    db.save(progress)
    db.put_topic(
        TopicMetadata(path_id="course", goal="Exam revision", emoji="🗺️"),
        [TopicSource(id="book", label="Topology notes", kind="book", source_id="notes")],
    )
    db.bind_session("course", "conversation")
    return db


@pytest.fixture
def client(store, monkeypatch):
    async def rows(read):
        return await read()

    monkeypatch.setattr(mastery_path, "LearningStore", lambda: store)
    monkeypatch.setattr(dashboard, "_workspace_rows", rows)
    app = FastAPI()
    app.include_router(mastery_path.router, prefix="/api/mastery-paths")
    app.include_router(dashboard.router, prefix="/api/dashboard")
    return TestClient(app)


def change(client, status, revision):
    return client.put(
        f"{TOPIC}/status", json={"status": status, "expected_revision": revision}
    )


def test_archiving_hides_overdue_reviews_and_restoring_keeps_original_date(client, store):
    before = client.get(TOPIC).json()
    assert before["next"]["action"] == "review"
    deadline = before["reviews"][0]["due_at"]
    assert before["reviews"][0]["due"]
    revision = before["path_revision"]
    saved = store.load("course")
    response = change(client, "archived", revision)
    assert response.status_code == 200
    archived = response.json()
    assert archived["metadata"]["status"] == "archived"
    assert archived["path_revision"] == revision + 1
    assert archived["sources"] == before["sources"]
    assert archived["session_count"] == 1
    assert archived["map"]["counts"] == before["map"]["counts"]
    assert archived["map"]["due_reviews"] == 0
    assert archived["reviews"] == []
    assert archived["next"]["action"] != "review"
    assert not store.has_active_topics()
    assert not store.list_all(include_archived=False)
    assert store.list_all() == ["course"]
    assert client.get(TOPICS).json()["topics"] == []
    assert client.get(f"{TOPICS}/index").json()["topics"] == []
    assert client.get(LIBRARY).json()["items"] == []
    for selection in ("archived", "all"):
        assert client.get(TOPICS, params={"status": selection}).json()["topics"] == [archived]
        assert client.get(LIBRARY, params={"status": selection}).json()["items"] == [archived]
        labels = client.get(f"{TOPICS}/index", params={"status": selection}).json()["topics"]
        assert labels == [
            {"path_id": "course", "name": "Topology", "emoji": "🗺️", "status": "archived"}
        ]
    assert client.get(PROGRESS).json()["review_queue"] == []
    assert client.get(f"{PROGRESS}/map").json()["map"]["due_reviews"] == 0
    assert client.get(f"{PROGRESS}/board").json()["cards"][0]["next_review_at"] is None
    detail = client.get(f"{PROGRESS}/objectives/point").json()["objective"]
    assert detail["review"] is None and detail["correct_count"] == 3
    assert detail["evidence_count"] == 3
    assert store.load("course").repetition_states == saved.repetition_states

    repeated = change(client, "archived", revision)
    assert repeated.json()["path_revision"] == revision + 1
    assert change(client, "active", revision).status_code == 409
    restored = change(client, "active", revision + 1).json()
    assert restored["path_revision"] == revision + 2
    assert restored["reviews"][0]["due_at"] == deadline
    assert restored["next"]["action"] == "review"
    assert client.get(TOPICS).json()["topics"][0]["path_id"] == "course"
    assert client.get(f"{TOPICS}?status=archived").json()["topics"] == []
    assert store.list_session_ids("course") == ["conversation"]
    reloaded = LearningStore(store.db_path.parent).load("course")
    exclude = {"version", "updated_at"}
    assert reloaded.model_dump(exclude=exclude) == saved.model_dump(exclude=exclude)
    events = store.list_events("course", after_revision=revision)
    assert [e.event_type for e in events] == ["topic.archived", "topic.restored"]


def test_pending_question_and_active_turn_are_preserved(client, store, monkeypatch):
    sessions = AsyncMock()
    sessions.get_turn.return_value = {"status": "running"}
    monkeypatch.setattr("deeptutor.services.session.get_session_store", lambda: sessions)
    service = LearningService(store)
    pending = PendingQuestion(
        question_id="q", knowledge_point_id="point", prompt="2+2?", expected_answer="4"
    )
    progress, interaction, _ = service.register_question("course", pending, session_id="conversation")
    lease = store.acquire_path_lease("course", "conversation", "turn")
    assert change(client, "archived", progress.version).status_code == 409
    assert store.get_path_lease("course") == lease
    assert store.get_active_interaction("course") == interaction
    # A restarted service can still see the lock from an already finished turn.
    sessions.get_turn.return_value = {"status": "completed"}
    assert change(client, "archived", progress.version).status_code == 200
    assert store.get_path_lease("course") is None
    assert store.get_active_interaction("course") == interaction
    assert store.load("course").pending_question == pending
    assert change(client, "active", progress.version + 1).status_code == 200
    assert store.get_active_interaction("course") == interaction
    assert store.load("course").pending_question == pending


def test_old_tabs_cannot_change_or_reactivate_an_archived_course(client, store):
    revision = store.load("course").version
    assert change(client, "archived", revision).status_code == 200
    saved = store.load("course")
    for method, url, body in (
        ("PUT", f"{TOPIC}/sessions/conversation/mode", {"mode": "study"}),
        ("PUT", f"{TOPIC}/review-settings", {"desired_retention": 0.91}),
        ("POST", f"{TOPIC}/objectives/point/override", {"mastered": True}),
        ("POST", f"{PROGRESS}/redo", {}),
        ("PATCH", PROGRESS, {"name": "Renamed"}),
        ("DELETE", PROGRESS, {}),
    ):
        assert client.request(method, url, json=body).status_code == 409
    with pytest.raises(ArchivedTopicError):
        store.bind_session("course", "another")
    with pytest.raises(ArchivedTopicError):
        store.acquire_path_lease("course", "conversation", "turn", bind_session=False)
    with pytest.raises(ArchivedTopicError):
        store.mutate("course", lambda tx: tx.touch())
    with pytest.raises(ArchivedTopicError):
        store.save(saved)
    with pytest.raises(ArchivedTopicError):
        store.delete("course")
    assert not store.get_path_lease("course")
    assert store.list_session_ids("course") == ["conversation"]
    assert store.load("course") == saved


def test_linked_book_exercises_do_not_change_an_archived_schedule(store, monkeypatch):
    store.set_topic_status("course", "archived", expected_revision=store.load("course").version)
    saved = store.load("course")
    monkeypatch.setattr(assessment, "_get_learning_store", lambda: store)
    record = assessment.AssessmentRecord(
        question_id="external",
        session_id="book-session",
        question="Exercise",
        source="book",
        mastery_path_id="course",
        knowledge_point_id="point",
    )
    assert not assessment._apply_linked_retention(record, result="incorrect", attempt_id="external")
    assert store.load("course") == saved


def test_archive_requires_an_existing_path_and_valid_status(client, store):
    assert client.put(
        f"{TOPICS}/unknown/status", json={"status": "archived", "expected_revision": 1}
    ).status_code == 404
    assert not store.exists("unknown")
    assert client.get(f"{TOPICS}?status=other").status_code == 422
    assert change(client, "all", 1).status_code == 422
    assert change(client, "archived", True).status_code == 422
    assert not store.is_topic_archived("course")
    store.save(LearningProgress(book_id="legacy"))
    store.set_topic_status("legacy", "archived", expected_revision=1)
    assert store.is_topic_archived("legacy")
    assert store.list_all(include_archived=False) == ["course"]
