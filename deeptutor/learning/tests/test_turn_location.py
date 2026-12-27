"""Persist the location at submit time, before the tutor can advance or rename it."""

from unittest.mock import AsyncMock

import pytest

from deeptutor.capabilities.mastery.flow import SessionFlow
from deeptutor.learning import turn_location
from deeptutor.learning.models import (
    KnowledgePoint,
    LearningModule,
    LearningProgress,
    PendingQuestion,
    RepetitionState,
)
from deeptutor.learning.scheduler import SpacedRepetitionScheduler
from deeptutor.learning.storage import LearningStore
from deeptutor.services.session._turn_runtime_shared import _request_snapshot_metadata


@pytest.fixture
def path():
    points = [
        KnowledgePoint(id=key, module_id="m", type="memory", name=name)
        for key, name in [("a", "First"), ("b", "Next"), ("c", "Last")]
    ]
    course = LearningProgress(
        book_id="path",
        modules=[LearningModule(id="m", name="Unit", order=0, knowledge_points=points)],
        knowledge_types={p.id: p.type for p in points},
        mastery_levels={"a": 1.0},
        repetition_states={"a": RepetitionState(next_review_at=1)},
    )
    course.review_queue = SpacedRepetitionScheduler().build_review_queue(course)
    return course


def test_phase_and_current_study_focus_override_unrelated_due_reviews(path):
    flow = SessionFlow(path_id="path", mode="study", study_id="c")
    assert turn_location.locations(path, flow, "study", "") == [{"id": "c", "name": "Last"}]
    assert turn_location.locations(path, flow, "review", "") == [{"id": "a", "name": "First"}]
    assert turn_location.locations(path, flow, "outline", "") == []
    assert turn_location.locations(path, flow, "other", "") == []
    assert turn_location.locations(None, flow, "study", "") == []
    assert turn_location.locations(path, flow, "study", "old-card") == []


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["mastery_answer", "mastery_skip"])
async def test_original_group_location_survives_advancement_and_rename(
    tmp_path, monkeypatch, path, action
):
    flow = SessionFlow(path_id="path", mode="study", study_id="c")
    path.pending_question = PendingQuestion(
        question_id="group",
        knowledge_point_id="b",
        question_type="group",
        questions=[
            PendingQuestion(
                question_id=f"q{i}", knowledge_point_id=key, prompt=f"Q{i}", expected_answer="42"
            )
            for i, key in enumerate(["b", "a", "b"])
        ],
    )
    assert not turn_location.locations(path, flow, "study", "stale")
    store = LearningStore(tmp_path)
    store.save(path)
    monkeypatch.setattr(turn_location, "LearningStore", lambda: store)
    monkeypatch.setattr(turn_location, "load_flow", AsyncMock(return_value=flow))
    payload = {
        "mastery_path_id": "path",
        "mastery_session_mode": "study",
        action: {"question_id": "group"},
    }
    payload["_turn_points"] = await turn_location.capture_location(payload, "session")
    snapshot = _request_snapshot_metadata(
        payload=payload,
        content="A",
        capability="mastery_path",
        config={},
        attachments=[],
        notebook_references=[],
        history_references=[],
        partner_group_references=[],
        question_notebook_references=[],
        book_references=[],
        persona="",
        memory_references=[],
        llm_selection=None,
    )["request_snapshot"]
    path.pending_question = None
    path.mastery_levels["b"] = 1
    path.modules[0].knowledge_points[1].name = "Renamed"
    assert turn_location.locations(path, flow, "study", "") == [{"id": "c", "name": "Last"}]
    assert snapshot["masterySessionMode"] == "study"
    assert snapshot["masteryPoints"] == [{"id": "b", "name": "Next"}, {"id": "a", "name": "First"}]
    assert snapshot["masteryAnswer" if action == "mastery_answer" else "masterySkip"] == {
        "question_id": "group"
    }
