"""Archiving a mastery topic hides its reviews and preserves its learning history."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from deeptutor.learning import service, storage
from deeptutor.learning.models import KnowledgePoint, KnowledgeType, LearningModule, TopicMetadata
from deeptutor.learning.policy import due_reviews
from deeptutor.learning.scheduler import SpacedRepetitionScheduler
from deeptutor.services.calendar import layers
from deeptutor.services.calendar.models import FootprintDay, ReviewDay, ReviewPathCount


def test_archived_topic_hides_overdue_review_but_keeps_footprint(
    tmp_path, sqlite_store, monkeypatch
):
    store = storage.LearningStore(tmp_path / "mastery")
    monkeypatch.setattr(storage, "LearningStore", lambda: store)
    monkeypatch.setattr("deeptutor.modules.catalog.module_enabled", lambda name: name == "mastery")
    monkeypatch.setattr("deeptutor.services.session.get_sqlite_session_store", lambda: sqlite_store)
    monkeypatch.setattr(
        "deeptutor.services.cron.service.get_cron_service",
        lambda: SimpleNamespace(list_jobs=lambda owner: []),
    )
    monkeypatch.setattr(layers, "owner_key", lambda: "fixture")

    start = datetime(2024, 1, 1, tzinfo=timezone.utc)
    path_id = "algebra"
    point = KnowledgePoint(id="kp", name="Rank", type=KnowledgeType.CONCEPT, module_id="m")
    course = service.LearningService(store)
    progress = course.create_topic(
        path_id,
        name="Algebra",
        modules=[LearningModule(id="m", name="Matrices", order=0, knowledge_points=[point])],
        metadata=TopicMetadata(path_id=path_id),
        sources=[],
    )
    monkeypatch.setattr(service, "time", SimpleNamespace(time=start.timestamp))
    course.record_qualitative(progress, point.id, passed=True, scheduler=SpacedRepetitionScheduler())
    (review,) = due_reviews(progress)
    due = datetime.fromtimestamp(review.due_at, timezone.utc)

    def calendar():
        return layers.read_layers("fixture", start, due + timedelta(days=1), "UTC")

    before = calendar()
    assert before.reviews == [
        ReviewDay(
            date=due.date().isoformat(),
            mastery=1,
            paths=[ReviewPathCount(id=path_id, title="Algebra", count=1)],
        )
    ]
    assert before.footprints == [FootprintDay(date="2024-01-01", mastery_evidence=1)]

    store.set_topic_status(path_id, "archived", expected_revision=progress.version)
    archived = calendar()
    assert archived.reviews == []
    assert archived.footprints == before.footprints

    store.set_topic_status(path_id, "active", expected_revision=store.load(path_id).version)
    assert calendar() == before
    (restored,) = due_reviews(store.load(path_id))
    assert restored.due_at == review.due_at
