"""Session boundaries keep study, review, evidence and current-point selection aligned."""

import json
import time
from unittest.mock import Mock

import pytest
import pytest_asyncio

from deeptutor.capabilities.mastery.flow import (
    FLOW_KEY,
    SessionFlow,
    load_flow,
    prepare_flow,
    save_flow,
    turn_flow,
)
from deeptutor.capabilities.mastery.loop import MasteryLoopCapability
from deeptutor.capabilities.mastery.pipeline import MasteryLoopPipeline
from deeptutor.capabilities.mastery.tools import (
    MasteryGradeTool,
    MasteryModeTool,
    MasteryOverrideTool,
)
from deeptutor.core.context import UnifiedContext
from deeptutor.learning import lesson_evidence
from deeptutor.learning.models import (
    KnowledgePoint,
    LearningModule,
    LearningProgress,
    PendingQuestion,
    RepetitionState,
)
from deeptutor.learning.policy import next_objective
from deeptutor.learning.scheduler import SpacedRepetitionScheduler
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import LearningStore
from deeptutor.services.session.sqlite_store import SQLiteSessionStore


def course():
    points = [
        KnowledgePoint(id=kp, name=kp, module_id="m", type="memory")
        for kp in ("old", "late", "lesson", "after")
    ]
    progress = LearningProgress(
        book_id="path",
        modules=[LearningModule(id="m", name="Module", order=0, knowledge_points=points)],
        knowledge_types={kp.id: kp.type for kp in points},
        mastery_levels={"old": 1.0, "late": 1.0},
        repetition_states={
            "old": RepetitionState(next_review_at=time.time() - 60, review_count=1),
            "late": RepetitionState(next_review_at=time.time() + 3600, review_count=1),
        },
    )
    progress.review_queue = SpacedRepetitionScheduler().build_review_queue(progress)
    return progress


def test_new_deadline_between_explanation_and_consent_does_not_change_study():
    p = course()
    p.review_queue[0].due_at = time.time() + 60
    flow = SessionFlow(path_id="path")
    flow.sync(p, "study")
    assert flow.study_id == "lesson"
    p.review_queue[0].due_at = time.time() - 1
    flow.sync(p, "study")
    assert next_objective(p).knowledge_point_id == "old"
    assert flow.next_step(p).knowledge_point_id == "lesson"
    assert not flow.offer_review
    p.mastery_levels["lesson"] = 1.0
    flow.sync(p, "study")
    assert flow.offer_review and flow.study_id == "after"
    resumed = SessionFlow.from_preferences("path", {FLOW_KEY: flow.dump()})
    resumed.sync(p, "study")
    assert not resumed.offer_review
    assert resumed.next_step(p).knowledge_point_id == "after"


def test_manual_interruption_resumes_selected_point_and_survives_outline_changes():
    p = course()
    flow = SessionFlow(path_id="path")
    flow.sync(p, "study")
    flow.focus(p, "after")
    flow.sync(p, "review", explicit=True)
    assert flow.next_step(p).knowledge_point_id == "old"
    restored = SessionFlow.from_preferences("path", {FLOW_KEY: flow.dump()})
    restored.sync(p, "study", explicit=True)
    assert restored.next_step(p).knowledge_point_id == "after"
    assert not restored.offer_review
    p.modules[0].knowledge_points.pop()
    restored.sync(p, "study")
    assert restored.study_id == "lesson"
    assert not SessionFlow.from_preferences("elsewhere", {FLOW_KEY: flow.dump()}).study_id


def test_outline_edit_does_not_restart_a_review_or_lose_its_return_point():
    p = course()
    flow = SessionFlow(path_id="path")
    flow.sync(p, "study")
    flow.sync(p, "review", explicit=True)
    flow.sync(p, "outline", explicit=True)
    for task in p.review_queue:
        task.due_at = time.time() - 1
    restored = SessionFlow.from_preferences("path", {FLOW_KEY: flow.dump()})
    restored.sync(p, "review", explicit=True)
    assert restored.reviews == [("old", 1)]
    assert restored.return_to_study and restored.study_id == "lesson"


def test_batch_preserves_order_even_if_risk_changes_and_waits_for_whole_card():
    p = course()
    for task in p.review_queue:
        task.due_at = time.time() - 60
    flow = SessionFlow(path_id="path")
    flow.sync(p, "review")
    assert len(flow.reviews) == 2 and not flow.return_to_study
    first, last = [key for key, _ in flow.reviews]
    tasks = {t.knowledge_point_id: t for t in p.review_queue}
    tasks[last].forgetting_risk = 1
    flow.sync(p, "review")
    assert flow.next_step(p).knowledge_point_id == first
    for key in (first, last):
        tasks[key].state.review_count += 1
        flow.sync(p, "review")
        if key == first:
            assert flow.next_step(p).knowledge_point_id == last
    p.pending_question = PendingQuestion(question_id="open", knowledge_point_id=last)
    assert flow.next_step(p).action == "answer_pending"
    assert not flow.finished(p)
    p.pending_question = None
    assert flow.finished(p) and flow.next_step(p).action == "complete"
    flow.sync(p, "review", explicit=True)
    assert len(flow.reviews) == 2


@pytest_asyncio.fixture
async def sitting(tmp_path, monkeypatch):
    store = LearningStore(root=tmp_path / "learning")
    sessions = SQLiteSessionStore(db_path=tmp_path / "chat.db")
    monkeypatch.setattr("deeptutor.learning.storage.LearningStore", lambda: store)
    monkeypatch.setattr("deeptutor.services.session.get_session_store", lambda: sessions)
    monkeypatch.setattr("deeptutor.services.session.get_sqlite_session_store", lambda: sessions)
    monkeypatch.setattr(
        "deeptutor.capabilities.mastery.tools._new_service", lambda: LearningService(store)
    )
    store.save(course())
    session = await sessions.create_session()
    return store, session["id"]


def context(sid, mode, **metadata):
    return UnifiedContext(
        session_id=sid,
        user_message="出题吧",
        metadata=dict(
            mastery_path_id="path", mastery_mode=True, mastery_session_mode=mode,
            turn_id="turn", **metadata,
        ),
    )


@pytest.mark.asyncio
async def test_study_snapshot_lesson_and_learner_confirmation_agree(sitting, monkeypatch):
    store, sid = sitting
    ctx = context(sid, "study")
    await prepare_flow(ctx)
    loop = MasteryLoopCapability()
    brief = await loop.pre_loop(ctx, None)
    status = json.loads(brief.content.split("\n", 1)[1])
    assert status["map"]["due_reviews"] == 1
    assert status["next"]["knowledge_point_id"] == "lesson"
    assert "due_review_ids" not in status
    assert "lesson" in [kp["id"] for kp in status["map"]["modules"][0]["knowledge_points"]]
    scope = Mock(return_value={})
    monkeypatch.setattr(lesson_evidence, "selected_scope", scope)
    await MasteryLoopPipeline(language="zh")._current_lesson_packet(ctx)
    assert scope.call_args.args[2] == "lesson"
    ctx.user_message = "确认已掌握本节"
    args = loop.augment_kwargs("mastery_override", {}, ctx)
    result = await MasteryOverrideTool().execute(
        **args, learner_request=ctx.user_message, knowledge_point_ids=["lesson"],
        action="confirm", expected_revision=store.load("path").version,
    )
    assert result.success, result.content
    data = json.loads(result.content)
    assert data["session_flow"]["offer_review"]
    assert data["next"]["knowledge_point_id"] == "after"
    await save_flow(ctx)
    assert (await load_flow("path", sid)).study_id == "after"


@pytest.mark.asyncio
@pytest.mark.parametrize("correct", [True, False])
async def test_review_card_completion_and_return_after_new_arrivals(sitting, correct):
    store, sid = sitting
    ctx = context(sid, "study")
    await prepare_flow(ctx)
    args = MasteryLoopCapability().augment_kwargs("mastery_mode", {}, ctx)
    change = await MasteryModeTool().execute(**args, mode="review")
    assert json.loads(change.content)["next"]["knowledge_point_id"] == "old"
    assert ctx.metadata["mastery_session_mode"] == "review"
    flow = await load_flow("path", sid)
    assert flow.return_to_study and flow.study_id == "lesson"
    progress = store.load("path")
    progress.repetition_states["late"].next_review_at = time.time() - 60
    progress.review_queue = SpacedRepetitionScheduler().build_review_queue(progress)
    store.save(progress)
    card = PendingQuestion(
        question_id="q", knowledge_point_id="old", module_id="m", prompt="1 + 1?",
        question_type="choice", expected_answer="A",
        options=[{"label": "A", "body": "2"}, {"label": "B", "body": "3"}],
    )
    LearningService(store).register_question("path", card, session_id=sid)
    grade = await MasteryGradeTool().execute(
        _mastery_path_id="path", _session_id=sid, _turn_id="answer",
        _mastery_flow=flow, question_id="q", answer="A" if correct else "B",
    )
    assert grade.success, grade.content
    receipt = json.loads(grade.content)
    assert receipt["session_flow"]["review_finished"]
    after = context(sid, "review", mastery_card_grade=receipt)
    await prepare_flow(after)
    flow = turn_flow(after)
    assert flow.summary(store.load("path"))["review_finished"]
    assert not flow.offer_review
    assert after.metadata["mastery_session_mode"] == ("study" if correct else "review")
    assert (await load_flow("path", sid)).mode == flow.mode
    if correct:
        assert flow.next_step(store.load("path")).knowledge_point_id == "lesson"
    else:
        assert flow.return_to_study and flow.next_step(store.load("path")).action == "complete"
