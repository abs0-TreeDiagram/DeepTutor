"""Exercise the tutor's ordinary tools against an isolated, mixed project outline."""

import json

import pytest

from deeptutor.capabilities.mastery import tools
from deeptutor.capabilities.mastery.flow import FLOW_KEY, SessionFlow
from deeptutor.learning import lesson_evidence, policy, semantic_assessment
from deeptutor.learning.models import (
    PendingQuestion,
    ProjectPolicy,
    TopicMetadata,
    TutorialProject,
)
from deeptutor.learning.projects import (
    get_project,
    project_packet,
    revoke_project_mastery,
    set_project_mastery,
)
from deeptutor.learning.review_strategy import scheduler_for_progress
from deeptutor.learning.service import LearningService, MasteryInteractionError
from deeptutor.learning.storage import ArchivedTopicError, LearningStore

PATH = "course"
A, B, C, D = (f"{PATH}_m0_kp{i}" for i in range(4))
SPEC = {"review": True, "question": "How can compactness be used here?"}
MODULES = [
    {
        "name": "Analysis",
        "objective": "Recognise a continuous image of a compact set.",
        "knowledge_points": [
            {"name": "Compactness"},
            {"name": "Proof", "project": SPEC},
            {"name": "Continuous images"},
            {"name": "Extensions", "project": {**SPEC, "review": False}},
        ],
    }
]
PASSAGE = {"location": "proof.md §2", "quote": "Pull back the open cover."}
ALTERNATIVE = {"location": "proof.pdf p3", "quote": "Extract a convergent subsequence."}


@pytest.fixture
def course(tmp_path, monkeypatch):
    service = LearningService(LearningStore(tmp_path))
    monkeypatch.setattr(tools, "_new_service", lambda: service)
    modules, error = tools._parse_modules(MODULES, PATH, 0)
    assert not error
    service.create_topic(
        PATH,
        name="Topology",
        metadata=TopicMetadata(path_id=PATH),
        sources=[],
        modules=modules,
        project_policy=ProjectPolicy(
            mode="custom", instructions="Proof, plus any useful extensions"
        ),
        tutorial_projects=[TutorialProject(title="Proof", chapter="I", reviewable=True)],
    )
    return service


def select(course, version="v1", anchor=PASSAGE, key=B):
    return set_project_mastery(
        course.store, PATH, key, version_id=version, anchors=[] if not anchor else [anchor]
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["auto", "none", "custom"])
async def test_creation_and_negotiation_preserve_policy_and_tutorial(tmp_path, monkeypatch, mode):
    from deeptutor.api.routers import mastery_path as api

    store = LearningStore(tmp_path)
    monkeypatch.setattr(api, "LearningStore", lambda: store)
    monkeypatch.setattr(tools, "_new_service", lambda: LearningService(store))
    requested = {
        "mode": mode,
        "instructions": "指定两项，允许酌情增补。" if mode == "custom" else "",
    }
    suggestions = (
        [{"chapter": "1", "title": "Proof", "question": SPEC["question"], "reviewable": True}]
        if mode != "none"
        else []
    )
    topic = await api.create_topic(
        api.ConfirmTopicRequest(
            name="Topology",
            goal="Compact spaces",
            project_policy=requested,
            tutorial_projects=suggestions,
        )
    )
    path_id = topic["path_id"]
    assert topic["project_policy"] == requested
    assert topic["tutorial_projects"] == suggestions
    ctx = {"_mastery_path_id": path_id, "_mastery_session_mode": "outline"}
    empty = json.loads((await tools.MasteryStatusTool().execute(**ctx)).content)
    assert empty["project_policy"] == requested
    assert empty.get("tutorial_projects", []) == suggestions
    # A later explicit decision during negotiation can change the initial preference.
    built = await tools.MasteryBuildTool().execute(**ctx, modules=MODULES)
    assert built.success, built.content
    settled = await api.get_topic(path_id)
    assert settled["map"]["counts"]["total"] == 2
    assert settled["project_policy"] == requested
    modules = settled["map"]["modules"]
    project = modules[0]["knowledge_points"][1]
    assert project["project"] == SPEC
    original_id = project["id"]
    project["name"] = "New title"
    del project["project"]  # older clients do not know about this field
    edited = await api.edit_topic_map(
        path_id,
        api.EditTopicMapRequest(modules=modules, expected_revision=settled["path_revision"]),
    )
    kept = edited["map"]["modules"][0]["knowledge_points"][1]
    assert kept["project"] == SPEC and kept["id"] == original_id
    assert not edited["retired_project_ids"]


@pytest.mark.asyncio
async def test_project_cannot_be_required_or_issued_as_a_group(course):
    from copy import deepcopy

    modules = deepcopy(MODULES)
    points = modules[0]["knowledge_points"]
    points[1]["client_ref"] = "optional"
    points[2]["prerequisite_refs"] = ["optional"]
    result = await tools.MasteryBuildTool().execute(
        _mastery_path_id=PATH, _mastery_session_mode="outline", modules=modules
    )
    assert not result.success and "prerequisite" in result.content
    progress = select(course)
    questions = [
        PendingQuestion(
            question_id=key,
            knowledge_point_id=key,
            prompt="Next step?",
            expected_answer="A",
            question_type="choice",
            options=["A: Take a cover", "B: Use a partition"],
        )
        for key in (B, C)
    ]
    with pytest.raises(semantic_assessment.AssessmentUnavailable, match="single-choice"):
        await semantic_assessment.bind_questions(course.store, progress, questions)
    assert not course.store.get_active_interaction(PATH)


def test_main_path_and_notice_ignore_projects_and_keep_open_main_card(course):
    progress, project = get_project(course.store, PATH, B)
    assert project.project.question == SPEC["question"]
    assert project.type.value == "procedure"
    assert project.assessment_capacity is None
    assert progress.project_policy.instructions.endswith("useful extensions")
    assert progress.tutorial_projects[0].reviewable
    assert policy.map_summary(progress)["counts"]["total"] == 2
    flow = SessionFlow(path_id=PATH)
    flow.sync(progress, "study")
    assert flow.study_id == A
    progress = course.set_learner_mastery_override(PATH, A, mastered=True)
    flow.sync(progress, "study")
    assert flow.study_id == C
    assert flow.summary(progress)["optional_projects"] == [
        {"name": "Proof", "url": f"/learning/mastery/{PATH}/projects/{B}"}
    ]
    resumed = SessionFlow.from_preferences(PATH, {FLOW_KEY: flow.dump()})
    resumed.sync(progress, "study")
    assert not resumed.optional_projects
    course.register_question(PATH, PendingQuestion(question_id="main", knowledge_point_id=C))
    selected = select(course)
    assert selected.pending_question.question_id == "main"
    assert course.store.get_active_interaction(PATH).interaction_id == "main"
    assert selected.repetition_states[B].review_count == 0
    assert selected.repetition_states[B].next_review_at > selected.project_mastery[B].confirmed_at
    assert not selected.quiz_attempts
    assert selected.project_mastery[B].version_id == "v1"
    assert policy.map_summary(selected)["counts"]["mastered"] == 1
    finished = course.set_learner_mastery_override(PATH, C, mastered=True)
    assert policy.map_summary(finished)["complete"]
    assert policy.next_objective(finished, study_id="").action == "complete"
    with pytest.raises(MasteryInteractionError):
        course.set_learner_mastery_override(PATH, B, mastered=False)
    with pytest.raises(ValueError):
        select(course, key=D)
    with pytest.raises(KeyError):
        select(course, key=A)


def test_unsupported_project_skips_review_without_blocking_other_points(course):
    course.set_learner_mastery_override(PATH, A, mastered=True)
    progress = select(course, anchor=None)
    assert B not in progress.repetition_states
    assert [task.knowledge_point_id for task in policy.due_reviews(progress, now=1e11)] == [A]
    assert policy.objective_report(progress, B)["project_review_paused"]
    with pytest.raises(lesson_evidence.LessonUnavailable, match="reliable"):
        project_packet(progress, B)


def test_external_exercise_link_cannot_schedule_a_project(course, monkeypatch):
    from deeptutor.learning import assessment

    monkeypatch.setattr(assessment, "_get_learning_store", lambda: course.store)
    assert assessment._is_trusted_linkage(PATH, A)
    assert not assessment._is_trusted_linkage(PATH, B)
    select(course)
    assert not assessment._is_trusted_linkage(PATH, B)


def test_version_replacement_archiving_and_revocation_are_independent_of_scores(course):
    selected = select(course)
    assert select(course).version == selected.version
    with pytest.raises(ValueError):
        select(course, "v1", ALTERNATIVE)
    old = project_packet(selected, B)
    latest = select(course, "v2", ALTERNATIVE)
    with pytest.raises(lesson_evidence.LessonUnavailable, match="version changed"):
        lesson_evidence.validate_evidence(course.store, latest, B, old)
    assert latest.project_mastery[B].version_id == "v2"
    course.store.set_topic_status(PATH, "archived", expected_revision=latest.version)
    with pytest.raises(ArchivedTopicError):
        revoke_project_mastery(course.store, PATH, B)
    archived = course.store.load(PATH)
    course.store.set_topic_status(PATH, "active", expected_revision=archived.version)
    progress = revoke_project_mastery(course.store, PATH, B)
    assert not progress.project_mastery and not progress.repetition_states
    assert not policy.due_reviews(progress, now=1e11)


@pytest.mark.asyncio
async def test_revise_review_flag_preserves_workspace_and_removed_ids_are_retired(course):
    select(course)
    context = {
        "_mastery_path_id": PATH,
        "_mastery_session_mode": "outline",
        "module_id": "course_m0",
    }
    result = await tools.MasteryReviseTool().execute(
        **context,
        rewrite=[
            {"knowledge_point_id": B, "name": "Renamed proof", "project": {**SPEC, "review": False}}
        ],
    )
    assert result.success, result.content
    progress, point = get_project(course.store, PATH, B)
    assert point.name == "Renamed proof" and not point.project.review
    assert not progress.project_mastery and B not in progress.repetition_states
    removed = await tools.MasteryReviseTool().execute(**context, remove=[B])
    assert removed.success, removed.content
    assert B in course.store.load(PATH).retired_project_ids
    rebuilt = await tools.MasteryBuildTool().execute(
        _mastery_path_id=PATH, _mastery_session_mode="outline", modules=MODULES
    )
    assert rebuilt.success, rebuilt.content
    assert course.store.load(PATH).modules[0].knowledge_points[1].id != B


@pytest.mark.asyncio
async def test_only_selected_solution_may_be_verified_and_a_miss_preserves_confirmation(
    course, monkeypatch
):
    ctx = {"_mastery_path_id": PATH, "_mastery_session_mode": "review"}
    args = {
        "knowledge_point_id": B,
        "question": "What is the first step?",
        "question_type": "choice",
        "options": {"A": "Pull back a cover", "B": "Use a partition"},
        "expected_answer": "A",
    }
    quiz = tools.MasteryQuizTool()
    assert not (await quiz.execute(**ctx, **args)).success
    select(course, "v1", ALTERNATIVE)
    selected = select(course, "v2", PASSAGE)
    # Even a previously prepared textbook lesson cannot supply an alternative proof.
    selected.lesson_evidence[B] = {"sources": [{"text": ALTERNATIVE["quote"]}]}
    course.store.save(selected)
    assert not (await quiz.execute(**{**ctx, "_mastery_session_mode": "study"}, **args)).success
    rejected = await quiz.execute(**ctx, **{**args, "question_type": "short", "options": None})
    assert not rejected.success
    seen = []

    async def verify(config, **request):
        messages = request["messages"]
        seen.extend(messages)
        source = json.loads(messages[1]["content"])["sources"][0]
        return {"supported": True, "citations": [{"passage_id": source["passages"][0]["id"]}]}

    monkeypatch.setattr(lesson_evidence, "_complete_json", verify)
    monkeypatch.setattr("deeptutor.services.llm.config.get_llm_config", lambda: object())
    posed = await quiz.execute(**ctx, **args)
    assert posed.success, posed.content
    assert (
        len(seen) == 2 and PASSAGE["quote"] in str(seen) and ALTERNATIVE["quote"] not in str(seen)
    )
    card = course.store.load(PATH).pending_question
    assert card.source_evidence["project_version"] == "v2"
    wrong = "B" if card.expected_answer == "A" else "A"
    progress, *_ = await course.grade_interaction_semantic(
        PATH, question_id=card.question_id, answer=wrong, scheduler=scheduler_for_progress(selected)
    )
    assert progress.repetition_states[B].consecutive_wrong == 1
    assert (
        progress.repetition_states[B].next_review_at < selected.repetition_states[B].next_review_at
    )
    assert policy.objective_report(progress, B)["mastery_source"] == "learner"
    assert not policy.objective_report(progress, B)["assessed_mastered"]
    assert progress.project_mastery[B].version_id == "v2"
    assert policy.next_objective(progress, study_id="").knowledge_point_id == A
    replacement = select(course, "v3", ALTERNATIVE)
    assert replacement.repetition_states[B].review_count == 0
    assert not next(
        task for task in replacement.review_queue if task.knowledge_point_id == B
    ).evidence_id
    progress = revoke_project_mastery(course.store, PATH, B)
    assert len(progress.quiz_attempts) == 1
    assert not policy.objective_report(progress, B)["mastered"]
