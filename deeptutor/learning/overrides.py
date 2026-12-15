"""Project learner confirmations into the scheduler without recording quiz evidence."""

from __future__ import annotations

from typing import TYPE_CHECKING

from deeptutor.learning.mastery import compute_mastery
from deeptutor.learning.models import (
    KnowledgePoint,
    LearnerMasteryOverride,
    LearningEvidence,
    LearningProgress,
)
from deeptutor.learning.policy import QUALITATIVE_TYPES, gate_threshold, independent_outcomes

if TYPE_CHECKING:
    from deeptutor.learning.scheduler import SpacedRepetitionScheduler


def _correct_to_pass(progress: LearningProgress, kp: KnowledgePoint) -> int:
    if kp.type in QUALITATIVE_TYPES:
        return 1
    outcomes = independent_outcomes(progress, kp.id)
    # An outstanding visual task may be the only thing holding the gate closed.
    threshold = gate_threshold(kp.type)
    if progress.mastery_levels.get(kp.id, 0) >= threshold:
        return 0
    for count in range(1, (kp.assessment_capacity or 5) + 1):
        outcomes.append(1.0)
        if compute_mastery(outcomes, kp.assessment_capacity) >= threshold:
            return count
    raise ValueError("The configured mastery gate cannot be reached.")


def _anchor(event: LearningEvidence) -> str:
    return event.evidence_id or f"{event.timestamp}:{event.question_id}"


def _reviews(claim: LearnerMasteryOverride) -> list[LearningEvidence]:
    return [
        LearningEvidence(
            knowledge_point_id=claim.knowledge_point_id,
            source="learner_override",
            assessment_type="review",
            timestamp=claim.created_at,
            result="correct",
            quality=1.0,
        )
        for _ in range(claim.simulated_correct or 0)
    ]


def with_confirmed_reviews(
    progress: LearningProgress, kp_id: str, events: list[LearningEvidence]
) -> list[LearningEvidence]:
    """Insert a confirmation at its original position, including same-time reviews."""
    claim = progress.learner_mastery_overrides.get(kp_id)
    if not claim or not claim.simulated_correct:
        return events
    position = 0
    if claim.after_evidence_id:
        for position, event in enumerate(events, 1):
            if _anchor(event) == claim.after_evidence_id:
                break
    return [*events[:position], *_reviews(claim), *events[position:]]


def before_removing_evidence(progress: LearningProgress, removed: set[int]) -> None:
    """Move the insertion point left if a repair removes the preceding event."""
    previous: dict[str, str] = {}
    for index, event in enumerate(progress.learning_evidence):
        key = event.knowledge_point_id
        if index not in removed:
            previous[key] = _anchor(event)
            continue
        claim = progress.learner_mastery_overrides.get(key)
        if claim and claim.after_evidence_id == _anchor(event):
            claim.after_evidence_id = previous.get(key, "")


def confirm(
    progress: LearningProgress,
    kp: KnowledgePoint,
    scheduler: SpacedRepetitionScheduler,
    *,
    now: float,
    note: str,
) -> None:
    latest = next(
        (e for e in reversed(progress.learning_evidence) if e.knowledge_point_id == kp.id), None
    )
    state = progress.repetition_states.get(kp.id)
    attempts = [a.question_id for a in progress.quiz_attempts if a.knowledge_point_id == kp.id]
    claim = LearnerMasteryOverride(
        knowledge_point_id=kp.id,
        note=note.strip()[:500],
        created_at=now,
        assessment_capacity=kp.assessment_capacity,
        simulated_correct=_correct_to_pass(progress, kp),
        after_attempt_id=attempts[-1] if attempts else "",
        after_attempt_occurrence=attempts.count(attempts[-1]) if attempts else 1,
        after_evidence_id=_anchor(latest) if latest else "",
        prior_state=state.model_copy(deep=True) if state and not latest else None,
    )
    progress.learner_mastery_overrides[kp.id] = claim
    progress.deferred_objectives.pop(kp.id, None)
    if not claim.simulated_correct:
        return
    if state is None:
        state = scheduler.get_initial_state(
            kp.type, now=now, desired_retention=progress.desired_retention
        )
        progress.repetition_states[kp.id] = state
    for review in _reviews(claim):
        scheduler.schedule_review(state, kp.type, review, now=now)
