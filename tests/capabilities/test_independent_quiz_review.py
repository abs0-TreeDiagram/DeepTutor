"""Check the solver boundary, issued-card invariants and source setting without network I/O."""

from contextlib import nullcontext
import json
from unittest.mock import AsyncMock

from fastapi import HTTPException
import pytest

from deeptutor.api.routers import mastery_path as routes
from deeptutor.capabilities.mastery import tools
from deeptutor.capabilities.mastery.loop import MasteryLoopCapability
from deeptutor.capabilities.mastery.pipeline import MasteryLoopPipeline
from deeptutor.capabilities.mastery.quiz_retry import QuizRetry
from deeptutor.core.context import UnifiedContext
from deeptutor.learning import lesson_evidence, quiz_review, semantic_assessment as semantic
from deeptutor.learning.models import PendingOption, QuizSettings
from deeptutor.learning.pending import public_pending_question
from deeptutor.learning.storage import LearningStore
from deeptutor.services.model_selection.tasks import TaskKind
from tests.capabilities.test_mastery_question_groups import group, leaf
from tests.capabilities.test_mastery_question_groups import service as service

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def isolated(service, monkeypatch):
    def scope(kind):
        assert kind is TaskKind.MASTERY_QUIZ_REVIEW
        return nullcontext("dedicated-review-model")

    monkeypatch.setattr(quiz_review, "task_llm_scope", scope)
    monkeypatch.setattr(tools, "_new_service", lambda: service)
    monkeypatch.setattr(routes, "LearningStore", lambda: service.store)
    monkeypatch.setattr(semantic, "_request", AsyncMock(side_effect=AssertionError("unexpected call")))


async def test_preferences_survive_reload_without_changing_course_revision(service):
    previous = service.store.load("p").version
    assert await routes.get_quiz_settings("p") == QuizSettings(strict=True, difficulty="medium")
    for difficulty in ("hard", "easy", None):
        settings = QuizSettings(strict=False, difficulty=difficulty)
        assert await routes.update_quiz_settings("p", settings) == settings
        assert LearningStore(service.store.db_path.parent).quiz_settings("p") == settings
        status = await tools.MasteryStatusTool().execute(_mastery_path_id="p", _working_brief=True)
        assert json.loads(status.content)["quiz_settings"] == settings.model_dump()
    assert service.store.load("p").version == previous
    with pytest.raises(HTTPException) as missing:
        await routes.update_quiz_settings("other", settings)
    assert missing.value.status_code == 404
    service.store.delete("p")
    assert service.store.quiz_settings("p") == QuizSettings()


@pytest.mark.parametrize("missing", [True, False])
async def test_pdf_preparation_is_optional_for_independent_practice(service, monkeypatch, missing):
    monkeypatch.setattr("deeptutor.learning.storage.LearningStore", lambda: service.store)
    monkeypatch.setattr(lesson_evidence, "selected_scope", lambda *a: {"source": ["test.pdf"]})

    def read(*args):
        if missing:
            return None
        raise lesson_evidence.LessonUnavailable("No current packet")

    monkeypatch.setattr(lesson_evidence, "cached_lesson", read)
    ctx = UnifiedContext(
        user_message="Quiz me",
        metadata={"mastery_path_id": "p", "mastery_mode": True, "mastery_session_mode": "study"},
    )
    pipeline = MasteryLoopPipeline(language="en")
    for strict in (False, True):
        service.store.set_quiz_settings("p", QuizSettings(strict=strict))
        await MasteryLoopCapability().pre_loop(ctx, None)
        payload, _ = await pipeline._current_lesson_packet(ctx)
        assert ("mastery_prepare_lesson" in payload["content"]) is strict
        assert ("must not block practice" in payload["content"]) is not strict


@pytest.mark.parametrize("raise_at", ["solve", "compare"])
async def test_provider_error_never_publishes_or_leaks_diagnostics(service, monkeypatch, raise_at):
    effects = [RuntimeError("private provider details")]
    if raise_at == "compare":
        effects.insert(0, {"clear": True, "answer": "x+x"})
    monkeypatch.setattr(semantic, "_request", AsyncMock(side_effect=effects))
    service.store.set_quiz_settings("p", QuizSettings(strict=False))
    result = await tools.MasteryQuizTool().execute(
        _mastery_path_id="p", knowledge_point_id="kp1", question="Simplify x+x.", expected_answer="2x"
    )
    assert not result.success
    assert "unavailable" in result.content
    assert "private provider" not in result.content
    assert not service.store.list_interactions("p")
    assert service.store.load("p").pending_question is None


@pytest.mark.parametrize("strict", [False, True])
@pytest.mark.parametrize("labels", [["B", "D"], ["D"], []])
async def test_closed_ball_double_key_never_published(service, monkeypatch, strict, labels):
    # r - s = s in this instance, so both B and D imply nesting.
    question = leaf(expected="B")
    question.question_type = "choice"
    question.prompt = "r=2s>0. Which upper bound on centre distance ensures containment?"
    question.options = [
        PendingOption(label=letter, body=body)
        for letter, body in zip("ABCD", ["r+s", "r-s", "r", "s"], strict=True)
    ]
    question.source_evidence = {"private": "private answer"}
    settings = QuizSettings(strict=strict)
    service.store.set_quiz_settings("p", settings)
    progress = service.store.load("p")

    async def solve(config, instruction, payload, **kwargs):
        assert config == "dedicated-review-model"
        assert "EVERY option" in instruction
        assert payload == {"prompt": question.prompt, "options": question.choice_map}
        assert kwargs["native_images"] == []
        return {"clear": True, "valid_labels": labels}

    monkeypatch.setattr(semantic, "_request", solve)
    with pytest.raises(semantic.AssessmentUnavailable, match="sole defensible"):
        await quiz_review.review_questions(service.store, progress, question)
    assert not question.quiz_review
    assert not service.store.list_interactions("p")


async def test_strict_mode_requires_both_gates(service, monkeypatch):
    solve = AsyncMock(return_value={"clear": True, "answer": "alpha"})
    monkeypatch.setattr(semantic, "_request", solve)
    blocked = AsyncMock(side_effect=semantic.AssessmentUnavailable("Unsupported by PDF"))
    monkeypatch.setattr(semantic, "bind_questions", blocked)
    result = await tools.MasteryQuizTool().execute(
        _mastery_path_id="p", knowledge_point_id="kp1", question="First letter?", expected_answer="alpha"
    )
    assert not result.success and "Unsupported by PDF" in result.content
    assert not service.store.list_interactions("p")
    solve.assert_awaited_once()
    blocked.assert_awaited_once()


async def test_loose_card_keeps_mode_on_reopen_grading_and_appeal(service, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("A previously issued independent-only question requested PDF evidence")

    monkeypatch.setattr(lesson_evidence, "validate_evidence", forbidden)
    monkeypatch.setattr(lesson_evidence, "question_snapshot", forbidden)
    solve = AsyncMock(side_effect=[{"clear": True, "answer": "4"}, {"clear": True, "answer": "5"}])
    monkeypatch.setattr(semantic, "_request", solve)
    service.store.set_quiz_settings("p", QuizSettings(strict=False))
    result = await tools.MasteryQuizTool().execute(
        _mastery_path_id="p", knowledge_point_id="kp1", question="2+2?", expected_answer="4"
    )
    assert result.success
    question = service.store.load("p").pending_question
    assert not question.quiz_review.strict and question.source_evidence == {}
    assert "quiz_review" not in public_pending_question(question).to_dict()
    service.store.set_quiz_settings("p", QuizSettings(strict=True))
    restored = await tools.MasteryQuizTool().execute(
        _mastery_path_id="p", pending_action="resume", resume_question_id=question.question_id
    )
    assert restored.success
    _, interaction, _ = await service.grade_interaction_semantic(
        "p", question_id=question.question_id, answer="5"
    )
    assert interaction.result["is_correct"] is False
    await service.repair_question_semantic(
        "p", question.question_id, action="correct", expected_answer="5", reason="fix key"
    )
    assert solve.await_count == 2
    assert service.store.get_interaction("p", question.question_id).result["is_correct"]


async def test_rechecking_the_receipt_rejects_modified_key(service, monkeypatch):
    monkeypatch.setattr(semantic, "_request", AsyncMock(return_value={"clear": True, "answer": "4"}))
    pending = leaf(expected="4")
    progress = service.store.load("p")
    await quiz_review.review_questions(service.store, progress, pending, strict=False)
    pending.expected_answer = "3"
    with pytest.raises(lesson_evidence.LessonUnavailable):
        semantic.validate_question(service.store, progress, pending)


@pytest.mark.parametrize("equivalent", [False, True])
async def test_equivalent_math_is_checked_after_blind_solution(service, monkeypatch, equivalent):
    responses = AsyncMock(side_effect=[
        {"clear": True, "answer": "x+x"},
        {"equivalent": equivalent},
    ])
    monkeypatch.setattr(semantic, "_request", responses)
    question = leaf(expected="2x")
    operation = quiz_review.review_questions(service.store, service.store.load("p"), question)
    if equivalent:
        await operation
    else:
        with pytest.raises(semantic.AssessmentUnavailable, match="disagrees"):
            await operation
    assert "2x" not in str(responses.await_args_list[0])
    assert responses.await_args_list[1].args[2]["results"] == ["x+x", "2x"]


async def test_invalid_leaf_retried_without_resolving_approved_sibling(service, monkeypatch):
    progress = service.store.load("p")
    solve = AsyncMock(side_effect=[
        {"clear": True, "answer": "alpha"},
        {"clear": False, "issue": "ambiguous"},
        {"clear": True, "answer": "beta"},
    ])
    monkeypatch.setattr(semantic, "_request", solve)
    draft = QuizRetry(("p", "s", "t"))
    pending = group()
    with pytest.raises(semantic.AssessmentUnavailable, match="Question 2"):
        await quiz_review.review_questions(service.store, progress, pending, strict=False)
    assert "retry_group_id" in draft.remember(pending, [{"question": "A"}, {"question": "B"}])
    assert draft.complete("g", [{"question": "C"}]) == [{"question": "A"}, {"question": "C"}]
    pending.questions[1].prompt = "Which letter comes second?"
    await quiz_review.review_questions(service.store, progress, pending, verified_ids=["q1"], strict=False)
    assert all(q.quiz_review for q in pending.questions)
    assert solve.await_count == 3
    assert solve.await_args.args[2]["group_prompt"] == pending.prompt


async def test_visual_review_gets_only_pixels(service, monkeypatch):
    question = leaf()
    question.visual_context = {"reference_answer": "PRIVATE"}
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AB"}}
    monkeypatch.setattr(
        "deeptutor.learning.visual_practice.verified_visual_images",
        lambda _: [{"type": "text", "text": "private location"}, image],
    )
    solve = AsyncMock(return_value={"clear": True, "answer": "alpha"})
    monkeypatch.setattr(semantic, "_request", solve)
    await quiz_review.review_questions(service.store, service.store.load("p"), question)
    assert solve.await_args.kwargs["native_images"] == [image]
    assert "PRIVATE" not in str(solve.await_args)
