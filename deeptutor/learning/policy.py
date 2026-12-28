"""Mastery Path policy — pure decisions over a :class:`LearningProgress`.

No LLM calls, no I/O. This is the engine the chat-loop tutor consults each
turn. It answers three questions:

* **is this objective mastered?** (:func:`is_mastered` — a HARD, per-type gate)
* **what should the learner work on next?** (:func:`next_objective`)
* **what does the whole map look like?** (:func:`map_summary`)

The gate is the heart of mastery-based learning. An objective only counts as
mastered when the evidence clears its threshold, and :func:`next_objective`
keeps returning the same objective until it does — advancement is *computed
from what is mastered*, never tracked by a stage counter. Objective ordering
follows module order then knowledge-point order; an objective the learner has
already proven is skipped (the "test out" / compression path) because the gate
reads proven mastery, not a fixed sequence of stages.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
import math
import time

from deeptutor.learning.mastery import compute_mastery
from deeptutor.learning.models import (
    KnowledgePoint,
    KnowledgeType,
    LearningEvidence,
    LearningProgress,
    QuizAttempt,
    RepetitionState,
    ReviewTask,
)
from deeptutor.learning.pending import PublicPendingQuestion, public_pending_question

# Quantitative gate for objective knowledge types: the learner must reach this
# mastery (recency-weighted accuracy; see ``mastery.compute_mastery``) before
# the objective unlocks. ~0.9 mirrors Alpha School's "90% before you advance".
QUANTITATIVE_GATE: dict[KnowledgeType, float] = {
    KnowledgeType.MEMORY: 0.9,
    KnowledgeType.PROCEDURE: 0.9,
}

# CONCEPT / DESIGN are gated qualitatively — a Feynman-style explanation judged
# by the tutor via ``mastery_assess`` — rather than by string-graded accuracy,
# because there is rarely a single canonical right answer to match against.
QUALITATIVE_TYPES: frozenset[KnowledgeType] = frozenset(
    {KnowledgeType.CONCEPT, KnowledgeType.DESIGN}
)

# Display mastery a qualitative pass maps to, so the map's colours agree with
# the gate even though qualitative mastery is a boolean, not a score. (The
# fail-side display is handled in ``LearningService.record_qualitative``.)
_QUALITATIVE_PASS_DISPLAY = 1.0


def path_display_name(progress: LearningProgress) -> str:
    """What to call this path, everywhere it is named.

    A path's own :attr:`~deeptutor.learning.models.LearningProgress.name` wins.
    Without one the first module's name stands in, and failing that the storage
    id — the behaviour every surface implemented separately before this
    function existed, which is why rebuilding a map used to rename the path
    (``mastery_build`` replaces module one) and why three surfaces could
    disagree about the same path.

    Derivation is the fallback, never the record: a named path keeps its name
    across every rebuild.
    """
    named = str(progress.name or "").strip()
    if named:
        return named
    first_module = progress.modules[0].name.strip() if progress.modules else ""
    return first_module or progress.book_id


def gate_threshold(kp_type: KnowledgeType) -> float:
    """The quantitative mastery bar for *kp_type* (qualitative types report
    their pass-display value so callers have a single number to show)."""
    if kp_type in QUALITATIVE_TYPES:
        return _QUALITATIVE_PASS_DISPLAY
    return QUANTITATIVE_GATE.get(kp_type, 0.9)


def _attempt_credit(attempt: QuizAttempt) -> float | None:
    if attempt.voided or not attempt.independent:
        return None
    return 0.5 if attempt.result == "partial" else float(attempt.is_correct)


def _credits(
    progress: LearningProgress, kp_id: str, *, include_claim: bool = False
) -> Iterator[tuple[float, int | None]]:
    """Yield credit and the capacity in force when it was earned, in append order."""
    claim = progress.learner_mastery_overrides.get(kp_id) if include_claim else None
    occurrence = 0
    if claim and not claim.after_attempt_id:
        for _ in range(claim.simulated_correct or 0):
            yield 1.0, claim.assessment_capacity
    for attempt in progress.quiz_attempts:
        if attempt.knowledge_point_id != kp_id:
            continue
        value = _attempt_credit(attempt)
        if value is not None:
            yield value, attempt.assessment_capacity
        # Voided attempts keep their position. Legacy retries can reuse an ID.
        if claim and claim.after_attempt_id and claim.after_attempt_id == attempt.question_id:
            occurrence += 1
            if occurrence == claim.after_attempt_occurrence:
                for _ in range(claim.simulated_correct or 0):
                    yield 1.0, claim.assessment_capacity
                claim = None


def current_score(progress: LearningProgress, kp_id: str, *, include_claim: bool = False) -> float:
    credits = list(_credits(progress, kp_id, include_claim=include_claim))
    if not credits:
        return 0.0
    return compute_mastery([value for value, _ in credits], credits[-1][1])


def independent_outcomes(progress: LearningProgress, kp_id: str) -> list[float]:
    """Chronological credit of the independent, non-voided attempts on *kp_id*.

    Only this evidence can open a quantitative gate: assisted attempts and
    targeted completions of a partial answer are practice, not proof.
    """
    return [value for value, _ in _credits(progress, kp_id)]


def _first_passing_attempt(
    kp: KnowledgePoint, attempts: Iterable[QuizAttempt]
) -> QuizAttempt | None:
    """Replay the quantitative gate in recording order, using each attempt's own capacity."""
    threshold = gate_threshold(kp.type)
    outcomes: list[float] = []
    for attempt in attempts:
        value = _attempt_credit(attempt)
        if value is None:
            continue
        outcomes.append(value)
        if compute_mastery(outcomes, attempt.assessment_capacity) >= threshold:
            return attempt
    return None


def gate_was_cleared(progress: LearningProgress, kp: KnowledgePoint) -> bool:
    """Whether independent evidence has ever cleared *kp*'s quantitative gate.

    ``mastery_levels`` is the recent quality and keeps moving with every
    attempt; the pass is a fact about evidence already given (#2458). A later
    partial or wrong review shortens the review interval through the
    scheduler instead of sending the learner back to re-learn the objective.
    Voiding the attempts that earned the pass withdraws it again.
    """
    attempts = (a for a in progress.quiz_attempts if a.knowledge_point_id == kp.id)
    return _first_passing_attempt(kp, attempts) is not None


def is_assessed_mastered(progress: LearningProgress, kp: KnowledgePoint) -> bool:
    """Whether ``kp`` clears its mastery gate.

    * MEMORY / PROCEDURE: recency-weighted accuracy ≥ the type's threshold,
      now or at any earlier point of its independent attempt history.
    * CONCEPT / DESIGN: a recorded qualitative pass (``mastery_assess``).
    """
    if kp.project:
        return False
    if not set(kp.required_visual_tasks).issubset(visual_achievements(progress, kp.id)):
        return False
    if kp.type in QUALITATIVE_TYPES:
        return bool(progress.qualitative_mastery.get(kp.id, False))
    return progress.mastery_levels.get(kp.id, 0.0) >= gate_threshold(kp.type) or gate_was_cleared(
        progress, kp
    )


def _verified_visual_task(event: LearningEvidence) -> str | None:
    if (
        event.result == "correct"
        and event.visual_context.get("key_status") == "verified"
        and not event.hints_used
    ):
        return event.visual_context.get("task")
    return None


def visual_achievements(progress: LearningProgress, kp_id: str) -> list[str]:
    """Independent source-verified visual tasks, separate from generic text scores."""
    return sorted(
        {
            task
            for event in progress.learning_evidence
            if event.knowledge_point_id == kp_id and (task := _verified_visual_task(event))
        }
    )


def first_mastery_times(progress: LearningProgress) -> dict[str, float]:
    """Dated passes for the current outline. Legacy scores alone have no known date.

    Derive these from the same snapshot as the map so resets, corrections and
    withdrawn claims take effect without a second log or a database migration.
    """
    attempts: dict[str, list[QuizAttempt]] = defaultdict(list)
    for attempt in progress.quiz_attempts:
        attempts[attempt.knowledge_point_id].append(attempt)
    qualitative: dict[str, float] = {}
    visual: dict[str, dict[str, float]] = defaultdict(dict)
    for event in progress.learning_evidence:
        key = event.knowledge_point_id
        if event.assessment_type == "qualitative" and event.result == "correct":
            qualitative.setdefault(key, event.timestamp)
        if task := _verified_visual_task(event):
            visual[key].setdefault(task, event.timestamp)

    dates: dict[str, float] = {}
    for module in progress.modules:
        for kp in module.knowledge_points:
            if kp.project:
                continue
            key = kp.id
            if kp.type in QUALITATIVE_TYPES:
                passed = qualitative.get(key) if progress.qualitative_mastery.get(key) else None
            else:
                passing = _first_passing_attempt(kp, attempts.get(key, ()))
                passed = passing.timestamp if passing else None
            if passed is not None and kp.required_visual_tasks:
                tasks = visual.get(key, {})
                if all(task in tasks for task in kp.required_visual_tasks):
                    passed = max(passed, *(tasks[task] for task in kp.required_visual_tasks))
                else:
                    passed = None
            claim = progress.learner_mastery_overrides.get(key)
            if claim and (passed is None or claim.created_at < passed):
                passed = claim.created_at
            if passed is not None and math.isfinite(passed) and passed > 0:
                dates[key] = passed
    return dates


def learning_stage(progress: LearningProgress, kp_id: str) -> str:
    attempts = [
        item
        for item in progress.quiz_attempts
        if item.knowledge_point_id == kp_id and not item.voided
    ]
    evidence = [item for item in progress.learning_evidence if item.knowledge_point_id == kp_id]
    if any(item.independent and item.is_correct for item in attempts) or any(
        item.assessment_type == "qualitative" and item.result == "correct" and not item.hints_used
        for item in evidence
    ):
        return "independently_demonstrated"
    if any(not item.independent for item in attempts) or any(item.hints_used for item in evidence):
        return "practiced_with_help"
    if attempts or evidence:
        return "practiced_not_demonstrated"
    explained = progress.explained_objectives.get(kp_id)
    if not explained:
        return "not_yet_covered"
    if (
        explained.get("coverage") == "partial"
        and explained.get("explanation_quote")
        and explained.get("delivery", {}).get("turn_id")
    ):
        return "partially_explained"
    # Keep historical notes, but do not invent proof of published teaching or
    # imply that a summary covered every part of a composite objective.
    return "teaching_record_unverified"


def mastery_source(progress: LearningProgress, kp: KnowledgePoint) -> str:
    """Return ``system`` or ``learner`` provenance for a cleared waypoint."""

    if kp.project:
        return "learner" if kp.project.review and kp.id in progress.project_mastery else ""
    if is_assessed_mastered(progress, kp):
        return "system"
    if kp.id in progress.learner_mastery_overrides:
        return "learner"
    return ""


def is_mastered(progress: LearningProgress, kp: KnowledgePoint) -> bool:
    """Whether the route may advance past ``kp``.

    The deterministic assessed gate remains available through
    :func:`is_assessed_mastered`.  An explicit learner claim may advance the
    route, but every public report exposes that different provenance.
    """

    return bool(mastery_source(progress, kp))


def display_mastery(progress: LearningProgress, kp: KnowledgePoint) -> float:
    """A 0..1 number for the map UI. Qualitatively-mastered points show full;
    otherwise the recency-weighted accuracy stands in."""
    if kp.project:
        return float(is_mastered(progress, kp))
    claim = progress.learner_mastery_overrides.get(kp.id)
    if kp.type in QUALITATIVE_TYPES:
        if progress.qualitative_mastery.get(kp.id) or (claim and claim.simulated_correct):
            return _QUALITATIVE_PASS_DISPLAY
    elif claim and claim.simulated_correct:
        return current_score(progress, kp.id, include_claim=True)
    return float(progress.mastery_levels.get(kp.id, 0.0))


def objective_status(progress: LearningProgress, kp: KnowledgePoint) -> str:
    """``"mastered"`` | ``"learning"`` | ``"new"`` for one knowledge point."""
    if is_mastered(progress, kp):
        return "mastered"
    seen = any(a.knowledge_point_id == kp.id and not a.voided for a in progress.quiz_attempts) or (
        kp.id in progress.qualitative_mastery
    )
    return "learning" if seen else "new"


def reviewable_tasks(progress: LearningProgress) -> list[ReviewTask]:
    """Scheduled items for objectives that have cleared the mastery gate.

    Failed attempts can also carry retry schedules, but review mode is limited
    to work the learner has already mastered.
    """
    mastered_ids = {
        kp.id
        for module in progress.modules
        for kp in module.knowledge_points
        if is_mastered(progress, kp) and (not kp.project or progress.project_mastery[kp.id].anchors)
    }
    return [task for task in progress.review_queue if task.knowledge_point_id in mastered_ids]


def due_reviews(progress: LearningProgress, *, now: float | None = None) -> list[ReviewTask]:
    """Mastered spaced-repetition tasks whose ``due_at`` has passed, highest forgetting
    risk first. Pure read over ``progress.review_queue`` (built by the scheduler)."""
    from deeptutor.learning.scheduler import review_sort_key

    moment = time.time() if now is None else now
    due = [task for task in reviewable_tasks(progress) if task.due_at <= moment]
    due.sort(key=lambda task: review_sort_key(task, now=moment))
    return due


@dataclass(frozen=True)
class NextStep:
    """What the tutor should do next, decided by the gate — not a stage cursor.

    ``action`` is advisory for the model's pedagogy; the binding fact is the
    objective and whether it is mastered. Values:

    * ``answer_pending`` — a posed question awaits the learner's answer.
    * ``review`` — a spaced-repetition item is due.
    * ``probe`` — an untouched objective; test out before teaching.
    * ``teach`` — teach an untouched objective before assessing it, by request.
    * ``practice`` — a quantitative objective below its gate.
    * ``assess`` — a qualitative objective awaiting a Feynman-style check.
    * ``complete`` — nothing left in the requested scope.
    """

    action: str
    module_id: str = ""
    module_name: str = ""
    knowledge_point_id: str = ""
    knowledge_point_name: str = ""
    knowledge_point_type: str = ""
    status: str = ""
    gate: str = ""
    mastery: float = 0.0
    threshold: float = 0.0
    reason: str = ""
    forgetting_risk: float = 0.0
    pending_prompt: str = ""
    pending_question: PublicPendingQuestion | None = None
    session_id: str = ""
    assessment_capacity: int | None = None

    def to_dict(self) -> dict:
        return {
            "action": self.action,
            "module_id": self.module_id,
            "module_name": self.module_name,
            "knowledge_point_id": self.knowledge_point_id,
            "knowledge_point_name": self.knowledge_point_name,
            "knowledge_point_type": self.knowledge_point_type,
            "status": self.status,
            "gate": self.gate,
            "mastery": round(self.mastery, 3),
            "threshold": round(self.threshold, 3),
            "assessment_capacity": self.assessment_capacity,
            "reason": self.reason,
            "forgetting_risk": round(self.forgetting_risk, 3),
            "pending_prompt": self.pending_prompt,
            "pending_question": (
                self.pending_question.to_dict() if self.pending_question is not None else None
            ),
            "session_id": self.session_id,
        }


def find_knowledge_point(
    progress: LearningProgress, kp_id: str
) -> tuple[KnowledgePoint | None, str, str]:
    """Return ``(kp, module_id, module_name)`` for *kp_id*, or ``(None, "", "")``."""
    for module in progress.modules:
        for kp in module.knowledge_points:
            if kp.id == kp_id:
                return kp, module.id, module.name
    return None, "", ""


def gate_kind(kp: KnowledgePoint) -> str:
    """Which gate ``kp`` has to clear — ``qualitative`` or ``quantitative``.

    Public because the tutor's tools report it too: a quiz attempt on a
    qualitative objective moves ``mastery_levels`` without moving the gate,
    so every surface that shows a mastery number has to be able to say which
    kind of gate that number is being read against.
    """
    if kp.project:
        return "project"
    return "qualitative" if kp.type in QUALITATIVE_TYPES else "quantitative"


def next_objective(
    progress: LearningProgress,
    *,
    now: float | None = None,
    pending_session_id: str = "",
    study_id: str | None = None,
    review_ids: tuple[str, ...] | None = None,
) -> NextStep:
    """Decide the next thing to work on. With no session scope:

    1. an outstanding posed question (grade it before moving on);
    2. a due spaced-repetition review (don't let mastered ground decay);
    3. the first not-yet-mastered objective in module/KP order (the gate IS
       the cursor — mastered objectives are skipped);
    4. otherwise the path is complete.

    A study session supplies its preferred unmastered point ("" for the
    first available one). A review session supplies an ordered, closed
    batch, including the empty batch. Open cards take priority in all scopes.
    """
    pending = progress.pending_question
    if pending is not None:
        kp, module_id, module_name = find_knowledge_point(progress, pending.knowledge_point_id)
        return NextStep(
            action="answer_pending",
            module_id=module_id or pending.module_id,
            module_name=module_name,
            knowledge_point_id=pending.knowledge_point_id,
            knowledge_point_name=kp.name if kp else "",
            knowledge_point_type=kp.type.value if kp else "",
            status=objective_status(progress, kp) if kp else "learning",
            gate=gate_kind(kp) if kp else "",
            mastery=display_mastery(progress, kp) if kp else 0.0,
            threshold=gate_threshold(kp.type) if kp and not kp.project else 0.0,
            assessment_capacity=kp.assessment_capacity if kp else None,
            reason="A posed question is awaiting the learner's answer; grade it with mastery_grade.",
            pending_prompt=pending.prompt,
            pending_question=public_pending_question(pending),
            session_id=str(pending_session_id or ""),
        )

    deferred_ids = set(progress.deferred_objectives)
    if study_id is not None:
        due = []
    elif review_ids is not None:
        by_id = {task.knowledge_point_id: task for task in reviewable_tasks(progress)}
        due = [by_id[key] for key in review_ids if key in by_id and key not in deferred_ids]
    else:
        due = [
            task
            for task in due_reviews(progress, now=now)
            if task.knowledge_point_id not in deferred_ids
        ]
    if due:
        kp, module_id, module_name = find_knowledge_point(progress, due[0].knowledge_point_id)
        if kp is not None:
            task = due[0]
            return NextStep(
                action="review",
                module_id=module_id,
                module_name=module_name,
                knowledge_point_id=kp.id,
                knowledge_point_name=kp.name,
                knowledge_point_type=kp.type.value,
                status=objective_status(progress, kp),
                gate=gate_kind(kp),
                mastery=display_mastery(progress, kp),
                threshold=gate_threshold(kp.type) if not kp.project else 0.0,
                assessment_capacity=kp.assessment_capacity,
                reason=(task.reason or "This objective is due for spaced-repetition review."),
                forgetting_risk=task.forgetting_risk,
            )

    if review_ids is not None:
        return NextStep(action="complete", reason="No items remain in this review batch.")

    fallback: NextStep | None = None
    deferred_fallback: NextStep | None = None
    for module in sorted(progress.modules, key=lambda m: m.order):
        for kp in module.knowledge_points:
            if kp.project or is_mastered(progress, kp):
                continue
            status = objective_status(progress, kp)
            gate = gate_kind(kp)
            if status == "new":
                action = (
                    "teach"
                    if progress.learner_profile is not None
                    and progress.learner_profile.teaching_strategy == "teach_first"
                    else "probe"
                )
            elif gate == "qualitative":
                action = "assess"
            else:
                action = "practice"
            step = NextStep(
                action=action,
                module_id=module.id,
                module_name=module.name,
                knowledge_point_id=kp.id,
                knowledge_point_name=kp.name,
                knowledge_point_type=kp.type.value,
                status=status,
                gate=gate,
                mastery=display_mastery(progress, kp),
                threshold=gate_threshold(kp.type),
                assessment_capacity=kp.assessment_capacity,
                reason=(
                    "No assessment recorded for this objective."
                    if status == "new"
                    else "Objective has not cleared its mastery gate."
                ),
            )
            if kp.id in deferred_ids:
                if deferred_fallback is None:
                    deferred_fallback = step
                continue
            if not study_id or kp.id == study_id:
                return step
            if fallback is None:
                fallback = step

    if fallback is not None:
        return fallback
    if deferred_fallback is not None:
        return deferred_fallback

    if study_id is not None:
        return NextStep(action="complete", reason="All study objectives are mastered.")
    return NextStep(action="complete", reason="All required objectives are mastered and no reviews are due.")


def _project_info(progress: LearningProgress, kp: KnowledgePoint) -> dict:
    if not kp.project:
        return {}
    selected = progress.project_mastery.get(kp.id)
    return {
        "project": kp.project.model_dump(),
        "project_version": selected.version_id if selected else "",
        "project_review_paused": bool(selected and not selected.anchors),
    }


def map_summary(progress: LearningProgress, *, now: float | None = None) -> dict:
    """A compact, render-ready snapshot of the whole path for the tutor's
    ``mastery_status`` tool and the dashboard."""
    counts = {"mastered": 0, "learning": 0, "new": 0, "total": 0}
    modules_out: list[dict] = []
    for module in sorted(progress.modules, key=lambda m: m.order):
        kps_out: list[dict] = []
        mastered = 0
        for kp in module.knowledge_points:
            status = objective_status(progress, kp)
            if not kp.project:
                counts[status] += 1
                counts["total"] += 1
                if status == "mastered":
                    mastered += 1
            kps_out.append(
                {
                    **_project_info(progress, kp),
                    "id": kp.id,
                    "name": kp.name,
                    "type": kp.type.value,
                    "prerequisite_ids": list(kp.prerequisite_ids),
                    "topic_source_ids": list(kp.topic_source_ids),
                    "status": status,
                    "mastery": round(display_mastery(progress, kp), 3),
                    "assessment_capacity": kp.assessment_capacity,
                    "mastery_source": mastery_source(progress, kp),
                    "override_note": (
                        progress.learner_mastery_overrides[kp.id].note
                        if kp.id in progress.learner_mastery_overrides
                        else ""
                    ),
                    "deferred": kp.id in progress.deferred_objectives,
                }
            )
        modules_out.append(
            {
                "id": module.id,
                "name": module.name,
                # What the module is for. Empty on outlines built before the
                # field existed; every reader falls back to the name.
                "objective": module.objective,
                "order": module.order,
                "mastered": mastered,
                "total": sum(not kp.project for kp in module.knowledge_points),
                "knowledge_points": kps_out,
            }
        )
    return {
        "name": path_display_name(progress),
        "counts": counts,
        "due_reviews": len(due_reviews(progress, now=now)),
        "complete": counts["total"] > 0 and counts["mastered"] == counts["total"],
        "modules": modules_out,
    }


def _review_report(
    progress: LearningProgress,
    kp_id: str,
    state: RepetitionState | None,
    due_at: float | None,
    *,
    now: float,
) -> dict | None:
    if state is None:
        return None
    task = next((item for item in progress.review_queue if item.knowledge_point_id == kp_id), None)
    from deeptutor.learning.review_strategy import scheduler_for_progress

    scheduler = scheduler_for_progress(progress)
    recall = scheduler.retrievability(state, now=now)
    risk = (
        task.forgetting_risk
        if task is not None
        else scheduler.forgetting_risk(state, progress, kp_id, now=now)
    )
    reason = (
        task.reason
        if task is not None
        else scheduler.review_reason(state, progress, kp_id, now=now)
    )
    return {
        "due_at": due_at,
        "interval_index": state.interval_index,
        "consecutive_correct": state.consecutive_correct,
        "consecutive_wrong": state.consecutive_wrong,
        "stability": round(state.stability, 3),
        "retrievability": round(recall, 3),
        "desired_retention": state.desired_retention,
        "lapse_count": state.lapse_count,
        "forgetting_risk": round(risk, 3),
        "reason": reason,
        "recent_failure": bool(
            state.consecutive_wrong
            or any(
                record.knowledge_point_id == kp_id and record.status in ("active", "retrying")
                for record in progress.error_records
            )
        ),
    }


def objective_report(
    progress: LearningProgress, kp_id: str, *, now: float | None = None
) -> dict | None:
    """Everything the engine knows about one objective, for review.

    ``map_summary`` stays deliberately thin because the tutor reads it on every
    turn; this is the opposite trade — the whole evidence trail behind a single
    objective, read only when someone opens it. ``None`` when *kp_id* is not on
    the path.
    """
    kp, module_id, module_name = find_knowledge_point(progress, kp_id)
    if kp is None:
        return None

    attempts = [
        {
            "question_id": attempt.question_id,
            "is_correct": attempt.is_correct,
            "result": attempt.result,
            "independent": attempt.independent,
            "answer": str(attempt.user_answer or ""),
            "error_type": attempt.error_type.value if attempt.error_type else "",
            "at": attempt.timestamp,
        }
        for attempt in progress.quiz_attempts
        if attempt.knowledge_point_id == kp_id and not attempt.voided
    ]
    state = progress.repetition_states.get(kp_id)
    due_at = next(
        (task.due_at for task in progress.review_queue if task.knowledge_point_id == kp_id),
        None,
    )
    moment = time.time() if now is None else now
    return {
        **_project_info(progress, kp),
        "id": kp.id,
        "name": kp.name,
        "type": kp.type.value,
        "module_id": module_id,
        "module_name": module_name,
        "status": objective_status(progress, kp),
        "gate": gate_kind(kp),
        "mastered": is_mastered(progress, kp),
        "assessed_mastered": is_assessed_mastered(progress, kp),
        "mastery_source": mastery_source(progress, kp),
        "has_learner_override": kp_id in progress.learner_mastery_overrides,
        "override_note": (
            progress.learner_mastery_overrides[kp_id].note
            if kp_id in progress.learner_mastery_overrides
            else ""
        ),
        "mastery": round(display_mastery(progress, kp), 3),
        "threshold": round(gate_threshold(kp.type), 3) if not kp.project else 0.0,
        "assessment_capacity": kp.assessment_capacity,
        "attempts": attempts,
        "correct_count": sum(1 for attempt in attempts if attempt["is_correct"]),
        # The learner's own words, kept as the evidence behind a qualitative pass.
        "explanation": progress.feynman_explanations.get(kp_id, ""),
        "explained": progress.explained_objectives.get(kp_id),
        "required_visual_tasks": kp.required_visual_tasks,
        "demonstrated_visual_tasks": visual_achievements(progress, kp_id),
        "review": _review_report(progress, kp_id, state, due_at, now=moment),
        "errors": [
            {
                "id": record.id,
                "error_type": record.error_type.value,
                "status": record.status,
                "self_attribution": record.self_attribution,
                "retries": len(record.retry_history),
                "created_at": record.created_at,
            }
            for record in progress.error_records
            if record.knowledge_point_id == kp_id
        ],
    }


__all__ = [
    "QUANTITATIVE_GATE",
    "QUALITATIVE_TYPES",
    "NextStep",
    "gate_kind",
    "gate_threshold",
    "first_mastery_times",
    "is_assessed_mastered",
    "is_mastered",
    "mastery_source",
    "display_mastery",
    "objective_status",
    "objective_report",
    "due_reviews",
    "find_knowledge_point",
    "next_objective",
    "map_summary",
    "path_display_name",
]
