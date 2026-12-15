"""Independent grades, learner-confirmed mastery and durable review history."""

from types import SimpleNamespace

import pytest

from deeptutor.capabilities.mastery import tools
from deeptutor.learning import assessment, policy, scheduler
from deeptutor.learning import service as service_module
from deeptutor.learning.mastery import compute_mastery
from deeptutor.learning.models import (
    InteractionStatus,
    KnowledgePoint,
    KnowledgeType,
    LearnerMasteryOverride,
    LearningEvidence,
    LearningModule,
    LearningProgress,
    PendingQuestion,
)
from deeptutor.learning.review_strategy import builtin_templates, scheduler_for_progress
from deeptutor.learning.service import LearningService, MasteryInteractionError, PendingOverrideConflict
from deeptutor.learning.storage import LearningConflictError, LearningStore

NOW = 1_800_000_000.0


@pytest.fixture
def service(tmp_path, monkeypatch):
    # Freeze both the service clock and the model's captured timestamp factory.
    clock = SimpleNamespace(time=lambda: NOW)
    for module in (service_module, policy, scheduler):
        monkeypatch.setattr(module, "time", clock)
    monkeypatch.setattr(
        service_module,
        "LearningEvidence",
        lambda **kw: LearningEvidence(**{"timestamp": clock.time(), **kw}),
    )
    svc = LearningService(LearningStore(tmp_path))
    monkeypatch.setattr(tools, "_new_service", lambda: svc)
    monkeypatch.setattr(assessment, "_get_learning_store", lambda: svc._store)
    return svc


def seed(service, capacity=3, *, custom=False, kind=KnowledgeType.MEMORY):
    points = [
        KnowledgePoint(id="a", name="Alpha", type=kind, module_id="m", assessment_capacity=capacity),
        KnowledgePoint(id="b", name="Beta", type="procedure", module_id="m", assessment_capacity=1),
    ]
    progress = LearningProgress(
        book_id="p",
        modules=[LearningModule(id="m", name="Unit", order=0, knowledge_points=points)],
        knowledge_types={kp.id: kp.type for kp in points},
        desired_retention=0.85,
    )
    if custom:
        progress.review_strategy = builtin_templates()["preset-exam-cramming"].as_binding(bound_at=NOW)
    service.save(progress)
    return progress


def grade(service, progress, outcome="correct", **options):
    service._apply_grade(
        progress,
        question_id=f"q{len(progress.quiz_attempts)}",
        knowledge_point_id="a",
        module_id="m",
        question_type="short",
        user_answer="yes" if outcome == "correct" else "no",
        expected_answer="yes",
        verdict={"result": outcome},
        scheduler=scheduler_for_progress(progress),
        **options,
    )


@pytest.mark.parametrize("capacity", range(1, 6))
def test_first_pass_and_later_failure(service, capacity):
    progress = seed(service, capacity)
    kp = progress.modules[0].knowledge_points[0]
    for index in range(1, capacity + 1):
        grade(service, progress)
        assert progress.mastery_levels["a"] == pytest.approx(index / capacity)
        assert policy.is_assessed_mastered(progress, kp) == (index == capacity)
    grade(service, progress, "incorrect")
    assert progress.mastery_levels["a"] < 0.9
    assert policy.is_assessed_mastered(progress, kp)
    assert {a.assessment_capacity for a in progress.quiz_attempts} == {capacity}


def test_partial_credit_and_existing_paths():
    assert compute_mastery([False, True], 1) == 1
    assert compute_mastery([False] + [True] * 4, 5) == 0.875
    assert compute_mastery([0.5] + [True] * 4, 5) == 0.9375
    assert [compute_mastery([True] * n) for n in (1, 2, 3)] == [0.5, 0.8, 1]
    for invalid in (0, 6, True, 1.5, "3"):
        with pytest.raises(ValueError):
            compute_mastery([True], invalid)


def test_capacity_changes_only_on_next_independent_attempt(service):
    progress = seed(service, None)
    kp = progress.modules[0].knowledge_points[0]
    grade(service, progress)
    kp.assessment_capacity = 1
    grade(service, progress, assistance_used=True)
    grade(service, progress, completes_question_id="q0")
    assert progress.mastery_levels["a"] == 0.5
    assert not policy.is_assessed_mastered(progress, kp)
    grade(service, progress)
    assert progress.mastery_levels["a"] == 1
    kp.assessment_capacity = 5
    grade(service, progress, "incorrect")
    assert progress.mastery_levels["a"] < 0.9 and policy.is_assessed_mastered(progress, kp)
    service.save(progress)
    repaired, _ = service.repair_question(
        "p", "q3", action="void", reason="invalid", scheduler=scheduler_for_progress(progress)
    )
    assert not policy.is_assessed_mastered(repaired, kp)
    assert repaired.mastery_levels["a"] == compute_mastery([True, False], 5)


@pytest.mark.parametrize(
    "capacity,prior,extra,custom",
    [
        (None, [], 3, False),
        (1, [], 1, False),
        (3, ["correct", "correct"], 1, False),
        (4, ["incorrect"], 4, True),
        (5, ["partial"], 4, True),
    ],
)
def test_confirmation_matches_real_grades_without_inventing_attempts(
    service, capacity, prior, extra, custom
):
    progress = seed(service, capacity, custom=custom)
    kp = progress.modules[0].knowledge_points[0]
    for outcome in prior:
        grade(service, progress, outcome)
    service.save(progress)
    control = progress.model_copy(deep=True)
    for _ in range(extra):
        grade(service, control)

    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    assert confirmed.learner_mastery_overrides["a"].simulated_correct == extra
    assert policy.display_mastery(confirmed, kp) == control.mastery_levels["a"]
    assert policy.next_objective(confirmed) == policy.next_objective(control)
    assert confirmed.repetition_states == control.repetition_states
    assert confirmed.repetition_states["a"].next_review_at > NOW
    assert policy.mastery_source(confirmed, kp) == "learner"
    assert not policy.is_assessed_mastered(confirmed, kp)
    assert confirmed.quiz_attempts == progress.quiz_attempts
    assert confirmed.mastery_levels == progress.mastery_levels
    assert confirmed.error_records == progress.error_records
    assert confirmed.learning_evidence == progress.learning_evidence
    assert service._store.count_learning_evidence("p") == len(prior)
    assert service.list_progress()["summaries"][0]["avg_mastery_pct"] == round(
        control.mastery_levels["a"] * 50
    )
    duplicate = service.set_learner_mastery_override("p", "a", mastered=True)
    assert duplicate.version == confirmed.version
    assert duplicate.repetition_states == confirmed.repetition_states
    scheduler_for_progress(duplicate).rebuild_from_evidence(duplicate, now=NOW)
    assert duplicate.repetition_states == control.repetition_states
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert revoked.repetition_states == progress.repetition_states
    assert revoked.mastery_levels == progress.mastery_levels
    assert not policy.is_mastered(revoked, kp)
    if not prior:
        assert not revoked.review_queue


def test_future_reviews_and_revocation_use_real_history(service):
    seed(service, 2)
    progress = service.set_learner_mastery_override("p", "a", mastered=True)
    kp = progress.modules[0].knowledge_points[0]
    grade(service, progress, "incorrect")
    assert policy.display_mastery(progress, kp) == compute_mastery([True, False], 2)
    assert not policy.is_assessed_mastered(progress, kp)
    for _ in range(2):
        grade(service, progress)
    assert policy.mastery_source(progress, kp) == "system"
    assert policy.objective_report(progress, "a")["has_learner_override"]
    service.save(progress)
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert policy.is_assessed_mastered(revoked, kp)
    assert revoked.quiz_attempts == progress.quiz_attempts
    assert revoked.repetition_states["a"] == scheduler_for_progress(progress).replay(
        kp.type, progress.learning_evidence, desired_retention=progress.desired_retention
    )


def test_voiding_confirmation_anchor_keeps_later_real_review_last(service):
    progress = seed(service, 3)
    grade(service, progress)
    service.save(progress)
    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    grade(service, confirmed, "incorrect")
    service.save(confirmed)
    scheduler = scheduler_for_progress(confirmed)
    repaired, _ = service.repair_question(
        "p", "q0", action="void", reason="broken key", scheduler=scheduler
    )
    kp = repaired.modules[0].knowledge_points[0]
    assert policy.display_mastery(repaired, kp) == compute_mastery([True, True, False], 3)
    assert repaired.repetition_states["a"].consecutive_wrong == 1
    assert len(repaired.learning_evidence) == 1
    assert repaired.learner_mastery_overrides["a"].after_evidence_id == ""
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert revoked.repetition_states["a"].review_count == 1
    assert policy.display_mastery(revoked, kp) == 0


def test_legacy_claim_and_qualitative_confirmation(service):
    progress = seed(service, None, kind=KnowledgeType.CONCEPT)
    kp = progress.modules[0].knowledge_points[0]
    progress.learner_mastery_overrides["a"] = LearnerMasteryOverride(knowledge_point_id="a")
    service.save(progress)
    old = service.set_learner_mastery_override("p", "a", mastered=True)
    assert not old.repetition_states and policy.display_mastery(old, kp) == 0
    service.set_learner_mastery_override("p", "a", mastered=False)
    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    assert confirmed.repetition_states["a"].review_count == 1
    assert policy.display_mastery(confirmed, kp) == 1
    assert not confirmed.qualitative_mastery and not confirmed.learning_evidence


def test_late_linked_review_includes_confirmation(service):
    seed(service, 2)
    service.set_learner_mastery_override("p", "a", mastered=True)
    record = assessment.AssessmentRecord(
        question_id="linked",
        session_id="s",
        question="An earlier question",
        source="book",
        created_at=NOW - 86400,
        mastery_path_id="p",
        knowledge_point_id="a",
    )
    assert assessment._apply_linked_retention(record, result="incorrect", attempt_id="linked")
    progress = service._store.load("p")
    assert progress.repetition_states["a"].review_count == 3
    assert progress.repetition_states["a"].last_review_at == NOW
    assert len(progress.learning_evidence) == 1
    recorded = progress.repetition_states["a"].model_copy(deep=True)
    scheduler_for_progress(progress).rebuild_from_evidence(progress, now=NOW)
    assert progress.repetition_states["a"] == recorded
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert revoked.repetition_states["a"].last_review_at == NOW - 86400


def test_confirmation_follows_last_attempt_when_a_legacy_id_was_reused(service):
    progress = seed(service, 2)
    for _ in range(2):
        grade(service, progress, "incorrect")
    progress.quiz_attempts[-1].question_id = progress.quiz_attempts[0].question_id
    service.save(progress)
    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    assert policy.display_mastery(confirmed, progress.modules[0].knowledge_points[0]) == 1


def test_legacy_state_without_evidence_tracks_settings_until_revocation(service):
    progress = seed(service)
    scheduler = scheduler_for_progress(progress)
    state = scheduler.get_initial_state(KnowledgeType.MEMORY, now=NOW - 86400)
    scheduler.schedule_review(
        state,
        KnowledgeType.MEMORY,
        LearningEvidence(knowledge_point_id="a", result="incorrect", timestamp=NOW - 86400),
    )
    progress.repetition_states["a"] = state
    service.save(progress)
    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    for path in (confirmed, progress):
        scheduler.set_desired_retention(path, 0.97, now=NOW)
        path.review_strategy = builtin_templates()["preset-exam-cramming"].as_binding(bound_at=NOW)
        scheduler_for_progress(path).rebuild_from_evidence(
            path, now=NOW, previous_scheduler=scheduler
        )
    service.save(confirmed)
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert revoked.repetition_states == progress.repetition_states


def test_visual_gate_never_gets_invented_evidence(service):
    progress = seed(service, 1)
    kp = progress.modules[0].knowledge_points[0]
    kp.required_visual_tasks = ["comparison"]
    grade(service, progress)
    service.save(progress)
    confirmed = service.set_learner_mastery_override("p", "a", mastered=True)
    assert policy.mastery_source(confirmed, kp) == "learner"
    assert confirmed.learner_mastery_overrides["a"].simulated_correct == 0
    assert confirmed.repetition_states == progress.repetition_states
    assert not policy.visual_achievements(confirmed, "a")
    revoked = service.set_learner_mastery_override("p", "a", mastered=False)
    assert not policy.is_mastered(revoked, kp)


def test_confirmation_does_not_drop_unrelated_or_submitted_questions(service):
    seed(service)
    first = PendingQuestion(question_id="q1", knowledge_point_id="a", prompt="A?", expected_answer="1")
    second = PendingQuestion(question_id="q2", knowledge_point_id="b", prompt="B?", expected_answer="2")
    card = PendingQuestion(
        question_id="group", knowledge_point_id="a", question_type="group", questions=[first, second]
    )
    before, _, _ = service.register_question("p", card)
    with pytest.raises(PendingOverrideConflict):
        service.set_learner_mastery_override("p", "a", mastered=True)
    assert service._store.load("p") == before
    service.record_question_answer("p", "1", interaction_id="group", answers={"q1": "1"})
    with pytest.raises(PendingOverrideConflict):
        service.set_learner_mastery_overrides("p", ["a", "b"], mastered=True)
    service.grade_interaction("p", answer="", question_id="group", answers={"q1": "1"})
    progress = service.set_learner_mastery_override("p", "b", mastered=True)
    assert progress.pending_question is None
    assert [a.question_id for a in progress.quiz_attempts] == ["q1"]
    assert service._store.get_interaction("p", "group").status == InteractionStatus.ABANDONED


@pytest.mark.asyncio
async def test_tool_validates_scope_and_replays_committed_batch_before_revision_check(service):
    before = seed(service, 1)
    tool = tools.MasteryOverrideTool()
    args = {
        "_mastery_path_id": "p",
        "_session_id": "s",
        "_turn_id": "t",
        "_mastery_session_mode": "study",
        "_learner_message": "请直接标记两项为已掌握",
        "learner_request": "直接标记两项为已掌握",
        "knowledge_point_ids": ["a", "b", "a"],
        "action": "confirm",
        "expected_revision": before.version,
    }
    for bad in [
        {"learner_request": "伪造请求"},
        {"knowledge_point_ids": ["a", "foreign"]},
        {"_mastery_session_mode": "outline"},
        {"expected_revision": True},
        {"expected_revision": 0},
        {"_learner_message": ""},
        {"_turn_id": ""},
    ]:
        assert not (await tool.execute(**{**args, **bad})).success
    assert service._store.load("p") == before
    response = await tool.execute(**args)
    assert response.success, response.content
    result = response.metadata["mastery_override"]
    assert result["changed_ids"] == ["a", "b"]
    assert result["next"]["action"] == "complete"
    assert all(item["next_review_at"] > NOW for item in result["results"])
    assert all(item["mastery_source"] == "learner" for item in result["results"])
    again = await tool.execute(**{**args, "knowledge_point_ids": ["b", "a"]})
    assert again.metadata["mastery_override"]["replayed"]
    assert service._store.load("p").version == result["path_revision"]
    with pytest.raises(LearningConflictError):
        service.set_learner_mastery_overrides("p", ["b"], mastered=False, expected_revision=0)
    with pytest.raises(MasteryInteractionError):
        service.set_learner_mastery_overrides("p", ["b", "unknown"], mastered=False)
    assert service._store.load("p").version == result["path_revision"]
    revoke = {
        **args,
        "action": "revoke",
        "_turn_id": "t2",
        "_learner_message": "撤销自主确认",
        "learner_request": "撤销自主确认",
        "expected_revision": result["path_revision"],
    }
    undone = await tool.execute(**revoke)
    assert undone.success and not service._store.load("p").review_queue
    assert (await tool.execute(**args)).metadata["mastery_override"]["replayed"]
    assert not service._store.load("p").learner_mastery_overrides


@pytest.mark.asyncio
async def test_study_confirm_reload_review_and_revoke(service, tmp_path):
    """Drive the same tools the tutor uses, with the learner choosing each step."""
    seed(service, 1)

    async def attempt(key, answer, mode):
        context = {"_mastery_path_id": "p", "_mastery_session_mode": mode}
        quiz = await tools.MasteryQuizTool().execute(
            **context, knowledge_point_id=key, question="2+2?", expected_answer="4",
            question_type="short",
        )
        assert quiz.success, quiz.content
        card = service.store.load("p").pending_question
        grade = await tools.MasteryGradeTool().execute(
            **context, question_id=card.question_id, _learner_message=answer
        )
        assert grade.success, grade.content
        return grade.metadata["mastery_grade"]

    failed = await attempt("a", "5", "study")
    assert not failed["is_correct"] and service.store.load("p").pending_question is None
    passed = await attempt("a", "4", "study")
    assert passed["mastery"] == 1 and passed["next"]["knowledge_point_id"] == "b"
    progress = service.set_learner_mastery_override("p", "b", mastered=True)
    reopened = LearningStore(tmp_path).load("p")
    deadline = progress.repetition_states["b"].next_review_at
    assert any(task.knowledge_point_id == "b" for task in policy.due_reviews(reopened, now=deadline))
    service_module.time.time = lambda: deadline
    review = await attempt("b", "3", "review")
    assert not review["is_correct"] and review["mastered"] and review["mastery"] == 0
    revoked = service.set_learner_mastery_override("p", "b", mastered=False)
    assert len(revoked.quiz_attempts) == 3
    assert revoked.repetition_states["b"].review_count == 1
    assert not policy.is_mastered(revoked, revoked.modules[0].knowledge_points[1])
