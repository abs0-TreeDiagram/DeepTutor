"""Exercise the verifier with real question cards and local provider doubles."""

from contextlib import nullcontext
import json
import re

import pytest

from deeptutor.capabilities.mastery import tools
from deeptutor.capabilities.mastery.loop import MasteryLoopCapability
from deeptutor.core.context import UnifiedContext
from deeptutor.learning import lesson_evidence
from deeptutor.learning import semantic_assessment as semantic
from deeptutor.services.llm import factory
from deeptutor.services.workspace import knowledge
from tests.capabilities.test_mastery_question_groups import group, leaf
from tests.capabilities.test_mastery_question_groups import service as service

pytestmark = pytest.mark.asyncio


def _packet(*pages, text="One paragraph.\n\nAnother paragraph."):
    return {
        "sources": [
            {"ref": {"kb_ref": "kb", "document_key": "book", "page_index": i}, "text": text}
            for i in pages
        ]
    }


def _approval(item):
    return {
        "question_id": item["question"]["question_id"],
        "supported": True,
        "citations": [{"passage_id": item["sources"][0]["passages"][0]["id"]}],
    }


@pytest.fixture
def progress(service, monkeypatch):
    monkeypatch.setattr(lesson_evidence, "validate_evidence", lambda *args, **kw: None)
    value = service.store.load("p")
    value.lesson_evidence = {"kp1": _packet(0), "kp2": _packet(1)}
    return value


async def test_verifier_selects_formula_and_server_preserves_exact_text(
    service, progress, monkeypatch
):
    formula = "$$\r\n" + r"\frac{a^{2}}{b} = \langle x , n \rangle" + "\r\n$$"
    progress.lesson_evidence["kp1"] = _packet(0, 1, text=f"设 $b>0$。\r\n{formula}\r\n证毕。")

    async def verify(config, instruction, payload, **kwargs):
        assert "passage_id" in instruction and "Do not copy" in instruction
        second = payload["sources"][1]
        assert "quote" not in second and "text" not in second
        selected = next(p for p in second["passages"] if p["text"] == formula)
        return {
            "supported": True,
            "citations": [{"passage_id": selected["id"], "quote": "rewritten"}],
        }

    monkeypatch.setattr(semantic, "_request", verify)
    question = leaf()
    await semantic.bind_question(service.store, progress, question)
    assert question.source_evidence["assessment_contract"]["citations"] == [
        {"index": 1, "quote": formula}
    ]
    assert "passages" not in str(question.source_evidence)
    assert "assessment_contract" not in progress.lesson_evidence["kp1"]


@pytest.mark.parametrize("bad_id", [True, "1", -1, 0, 9999, None])
async def test_invalid_id_cannot_fall_back_to_matching_quote(
    service, progress, monkeypatch, bad_id
):
    calls = []

    async def verify(config, instruction, item, **kwargs):
        calls.append(item)
        return {
            "supported": True,
            "citations": [{"passage_id": bad_id, "index": 0, "quote": "One paragraph."}],
        }

    monkeypatch.setattr(semantic, "_request", verify)
    question = leaf()
    with pytest.raises(semantic.AssessmentUnavailable, match="passage ID"):
        await semantic.bind_question(service.store, progress, question)
    assert len(calls) == 2 and "assessment_contract" not in question.source_evidence


async def test_visual_citation_stays_bound_to_the_original_page(service, progress, monkeypatch):
    progress.lesson_evidence["kp1"] = _packet(2, text="")
    citation = {"index": 0, "visual_observation": "Both lines intersect at the marked point."}

    async def verify(config, instruction, item, **kwargs):
        assert not item["sources"][0]["passages"]
        return {"supported": True, "citations": [citation]}

    monkeypatch.setattr(semantic, "_request", verify)
    question = leaf()
    await semantic.bind_question(service.store, progress, question)
    assert question.source_evidence["assessment_contract"]["citations"] == [citation]


@pytest.mark.parametrize("error", ["cross_question", "missing", "duplicate"])
async def test_only_uncertain_leaf_is_rechecked(service, progress, monkeypatch, error):
    calls = []

    async def verify(config, instruction, payload, **kwargs):
        calls.append(payload)
        if len(calls) == 1:
            first, second = payload["questions"]
            a, b = _approval(first), _approval(second)
            if error == "cross_question":
                b["citations"] = a["citations"]
                return {"contracts": [b, a]}
            return {"contracts": [a] if error == "missing" else [b, a, b]}
        assert payload["question"]["question_id"] == "q2"
        assert [s["ref"]["page_index"] for s in kwargs["sources"]] == [1]
        return _approval(payload)

    monkeypatch.setattr(semantic, "_request", verify)
    questions = group().questions
    await semantic.bind_questions(service.store, progress, questions)
    assert len(calls) == 2
    assert all(q.source_evidence["assessment_contract"] for q in questions)


@pytest.mark.parametrize("case", ["eight_pages", "shared", "large_images"])
async def test_pdf_limits_apply_per_request_through_grading(service, progress, monkeypatch, case):
    progress.lesson_evidence["kp1"] = _packet(0, 1, 2, 3)
    progress.lesson_evidence["kp2"] = (
        _packet(2, 3, 4, 5) if case != "eight_pages" else _packet(4, 5, 6, 7)
    )
    for source in progress.lesson_evidence["kp2"]["sources"]:
        source["ref"]["node_id"] = "another-hit"
    service.save(progress)
    rendered, calls = [], []

    def images(sources):
        pages = [s["ref"]["page_index"] for s in sources]
        assert len(pages) <= 6
        if case == "large_images" and len(pages) > 4:
            raise lesson_evidence.LessonImageBudgetExceeded("Too many bytes")
        rendered.append(pages)
        return {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,page{i}"}}
                for i in pages
            ],
        }

    async def complete(**kwargs):
        assert kwargs["allow_image_fallback"] is False
        payload = json.loads(kwargs["messages"][1]["content"])
        calls.append(payload)
        if isinstance(payload, list):
            return json.dumps(
                {
                    "verdicts": [
                        {
                            "question_id": item["question_id"],
                            "result": "correct",
                            "confidence": 1,
                            "feedback": "Equivalent",
                        }
                        for item in payload
                    ]
                }
            )
        if "questions" in payload:
            return json.dumps({"contracts": [_approval(q) for q in payload["questions"]]})
        return json.dumps(_approval(payload))

    monkeypatch.setattr(knowledge, "learning_source_access", lambda names: nullcontext())
    monkeypatch.setattr(lesson_evidence, "image_message", images)
    monkeypatch.setattr(factory, "complete_with_config", complete)
    question = group()
    await semantic.bind_questions(service.store, progress, question.questions, object())
    service.register_question("p", question)
    progress, interaction, _ = await service.grade_interaction_semantic(
        "p",
        question_id="g",
        answer="",
        config=object(),
        answers={"q1": "first letter", "q2": "second letter"},
    )
    assert interaction.result["complete"] and len(progress.quiz_attempts) == 2
    expected = {
        "shared": [[0, 1, 2, 3, 4, 5]],
        "eight_pages": [[0, 1, 2, 3], [4, 5, 6, 7]],
        "large_images": [[0, 1, 2, 3], [2, 3, 4, 5]],
    }
    assert rendered == expected[case] * 2
    assert len(calls) == len(rendered)


async def test_second_grading_batch_failure_does_not_write_partial_progress(
    service, progress, monkeypatch
):
    progress.lesson_evidence = {"kp1": _packet(0, 1, 2, 3), "kp2": _packet(4, 5, 6, 7)}
    service.save(progress)
    question = group()

    async def request(config, instruction, payload, **kwargs):
        if not isinstance(payload, list):
            return _approval(payload)
        if payload[0]["question_id"] == "q2":
            raise semantic.AssessmentUnavailable("Provider unavailable")
        return {
            "verdicts": [
                {"question_id": "q1", "result": "correct", "confidence": 1, "feedback": "OK"}
            ]
        }

    from deeptutor.learning.service import MasteryInteractionError

    monkeypatch.setattr(semantic, "_request", request)
    await semantic.bind_questions(service.store, progress, question.questions)
    service.register_question("p", question)
    with pytest.raises(MasteryInteractionError, match="Provider unavailable"):
        await service.grade_interaction_semantic(
            "p", question_id="g", answer="", answers={"q1": "first", "q2": "second"}
        )
    after = service.store.load("p")
    assert not after.quiz_attempts and not after.learning_evidence
    assert after.pending_question.question_id == "g"


async def test_one_question_is_never_truncated_to_fit_the_image_limit(
    service, progress, monkeypatch
):
    progress.lesson_evidence["kp1"] = _packet(*range(7))

    async def no_request(**kwargs):
        pytest.fail("An oversized standalone request reached the provider")

    monkeypatch.setattr(factory, "complete_with_config", no_request)
    with pytest.raises(semantic.AssessmentUnavailable, match="six source pages"):
        await semantic.bind_question(service.store, progress, leaf(), object())
    visual = [
        {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{i}"}} for i in range(7)
    ]
    with pytest.raises(semantic.AssessmentUnavailable, match="request budget"):
        await semantic.judge_answers(object(), [{"question_id": "q1", "_visual_images": visual}])


@pytest.mark.parametrize("retry", ["one", "split", "full", "changed_key", "changed_source"])
async def test_tutor_repairs_group_and_only_reuses_unchanged_approved_items(
    service, progress, monkeypatch, retry
):
    if retry == "split":
        progress.lesson_evidence = {"kp1": _packet(0, 1, 2, 3), "kp2": _packet(4, 5, 6, 7)}
    service.save(progress)
    monkeypatch.setattr(tools, "_new_service", lambda: service)
    context = UnifiedContext(
        session_id="s",
        metadata={"mastery_mode": True, "mastery_path_id": "p", "turn_id": "t"},
    )
    capability = MasteryLoopCapability()
    calls = []

    async def verify(config, instruction, payload, **kwargs):
        items = payload.get("questions", [payload])
        calls.append([item["question"] for item in items])
        answers = [_approval(item) for item in items]
        if items[-1]["question"]["prompt"] == "Second?":
            answers[-1].update(supported=False, citations=[])
        return {"contracts": answers} if len(answers) > 1 else answers[0]

    async def quiz(**kwargs):
        bound = capability.augment_kwargs("mastery_quiz", kwargs, context)
        return await tools.MasteryQuizTool().execute(**bound)

    monkeypatch.setattr(semantic, "_request", verify)
    first = {
        "knowledge_point_id": "kp1",
        "question": "Which letter is first?",
        "question_type": "choice",
        "options": [{"label": "A", "body": "alpha"}, {"label": "B", "body": "beta"}],
        "expected_answer": "A",
    }
    second = {"knowledge_point_id": "kp2", "question": "Second?", "expected_answer": "beta"}
    result = await quiz(question="Practice", questions=[first, second])
    assert not result.success and "Question 2 (kp2)" in result.content
    assert "alpha" not in result.content and "beta" not in result.content
    assert not service.store.list_interactions("p")
    assert service.store.load("p").pending_question is None
    token = re.search("retry_group_id='([a-f0-9]+)'", result.content)[1]
    invalid = await quiz(retry_group_id="stale", questions=[second])
    initial_calls = 2 if retry == "split" else 1
    assert not invalid.success and len(calls) == initial_calls
    other = UnifiedContext(session_id="s", metadata={**context.metadata, "turn_id": "other"})
    other_result = await tools.MasteryQuizTool().execute(
        **capability.augment_kwargs(
            "mastery_quiz", {"retry_group_id": token, "questions": [second]}, other
        )
    )
    assert not other_result.success and len(calls) == initial_calls
    second["question"] = "Which letter follows the first?"
    if retry == "changed_source":
        updated = service.store.load("p")
        updated.lesson_evidence["kp1"] = _packet(4, text="New evidence")
        service.save(updated)
    if retry == "changed_key":
        first["expected_answer"] = "B"
    if retry in ("full", "changed_key"):
        result = await quiz(question="Practice", questions=[first, second])
    else:
        result = await quiz(retry_group_id=token, questions=[second])
    assert result.success, result.content
    assert "assessment_contract" not in str(result.metadata)
    saved = service.store.load("p").pending_question
    assert saved.prompt == "Practice"
    assert [q.prompt for q in saved.questions] == [first["question"], second["question"]]
    assert len(calls) == initial_calls + 1
    if retry in ("one", "full", "split"):
        assert [q["knowledge_point_id"] for q in calls[-1]] == ["kp2"]
        assert semantic.question_contract(saved.questions[0]) == calls[0][0]
    else:
        assert [q["knowledge_point_id"] for q in calls[-1]] == ["kp1", "kp2"]
    if retry == "changed_source":
        assert saved.questions[0].source_evidence["sources"][0]["text"] == "New evidence"
    assert all(q.source_evidence["assessment_contract"] for q in saved.questions)
    assert not (await quiz(retry_group_id=token, questions=[second])).success
