"""Conversation-local study focus and finite review rounds.

Only the focus and the starting review counters live on the conversation.
The path remains the authority for grades, deadlines and open questions.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from deeptutor.capabilities.mastery.mode import REVIEW, STUDY, enforced_mode, normalize_mode
from deeptutor.learning.models import LearningProgress
from deeptutor.learning.policy import (
    NextStep,
    due_reviews,
    find_knowledge_point,
    is_mastered,
    next_objective,
)

logger = logging.getLogger(__name__)
FLOW_KEY = "mastery_session_flow"


class SessionFlow(BaseModel):
    path_id: str
    mode: str = ""
    study_id: str = ""
    # None means a round has not started. [] means no more items in this round.
    reviews: list[tuple[str, int]] | None = None
    return_to_study: bool = False
    # These notices apply to the turn that reached the boundary only.
    offer_review: bool = Field(default=False, exclude=True)
    resumed_study: bool = Field(default=False, exclude=True)
    optional_projects: list[dict[str, str]] = Field(default_factory=list, exclude=True)

    @classmethod
    def from_preferences(cls, path_id: str, preferences: dict) -> SessionFlow:
        saved = preferences.get(FLOW_KEY)
        if isinstance(saved, dict) and saved.get("path_id") == path_id:
            try:
                return cls.model_validate(saved)
            except ValidationError:
                logger.debug("Discarded invalid mastery session focus")
        return cls(
            path_id=path_id, mode=enforced_mode(preferences.get("mastery_session_mode")) or ""
        )

    def dump(self) -> dict:
        return self.model_dump(mode="json")

    def focus(self, progress: LearningProgress, kp_id: str) -> None:
        """Follow an explicitly taught or examined study point across turns."""
        if self.mode == STUDY and kp_id and kp_id != self.study_id:
            kp = find_knowledge_point(progress, kp_id)[0]
            if kp and not kp.project and not is_mastered(progress, kp):
                self.study_id = kp_id

    def sync(self, progress: LearningProgress, mode: str, *, explicit: bool = False) -> None:
        """Reconcile with current path data without writing to it."""
        previous = self.mode
        self.mode = enforced_mode(mode) or ""
        if self.mode != previous or explicit:
            self.offer_review = self.resumed_study = False
            self.optional_projects = []
        # A detour to edit the outline must preserve an unfinished review.
        if self.mode == STUDY:
            self.reviews = None
            self.return_to_study = False
            if progress.pending_question:
                self.focus(progress, progress.pending_question.knowledge_point_id)
                return
            prior = find_knowledge_point(progress, self.study_id)[0]
            mastered = prior is not None and is_mastered(progress, prior)
            if (
                prior and not prior.project and not mastered
                and prior.id not in progress.deferred_objectives
            ):
                return
            if mastered and previous == STUDY and not explicit:
                self.offer_review = bool(due_reviews(progress))
            target = next_objective(progress, study_id="").knowledge_point_id
            if target != self.study_id and (mastered or not self.study_id):
                self.optional_projects = _projects_before(progress, target)
            self.study_id = target
        elif self.mode == REVIEW:
            due = {
                task.knowledge_point_id: task.state.review_count
                for task in due_reviews(progress)
                if task.knowledge_point_id not in progress.deferred_objectives
            }
            if self.reviews is None or (explicit and previous == REVIEW and not self.reviews):
                self.reviews = list(due.items())
                self.return_to_study = previous == STUDY and bool(self.reviews)
            else:
                # A failed or same-day attempt can leave the deadline unchanged.
                # Count real reviews, and never append newly due tasks here.
                self.reviews = [(kp, n) for kp, n in self.reviews if due.get(kp) == n]

    def next_step(
        self, progress: LearningProgress, *, pending_session_id: str = ""
    ) -> NextStep:
        return next_objective(
            progress,
            pending_session_id=pending_session_id,
            study_id=self.study_id if self.mode == STUDY else None,
            review_ids=tuple(kp for kp, _ in self.reviews or ()) if self.mode == REVIEW else None,
        )

    def finished(self, progress: LearningProgress) -> bool:
        return self.mode == REVIEW and self.reviews == [] and progress.pending_question is None

    def summary(self, progress: LearningProgress) -> dict:
        return {
            **({"optional_projects": self.optional_projects} if self.optional_projects else {}),
            "study_id": self.study_id,
            "offer_review": self.offer_review,
            "review_remaining": len(self.reviews or ()),
            "return_to_study": self.return_to_study,
            "review_finished": self.finished(progress) or self.resumed_study,
        }


def _projects_before(progress: LearningProgress, target: str) -> list[dict[str, str]]:
    """Offer only the consecutive optional projects at this main-path boundary."""
    offers = []
    for module in sorted(progress.modules, key=lambda m: m.order):
        for kp in module.knowledge_points:
            if kp.id == target:
                return offers
            if not kp.project:
                offers = []
            elif not is_mastered(progress, kp):
                offers.append({
                    "name": kp.name,
                    "url": f"/learning/mastery/{progress.book_id}/projects/{kp.id}",
                })
    return offers if not target else []


async def load_flow(path_id: str, session_id: str) -> SessionFlow:
    if session_id:
        from deeptutor.services.session import get_session_store

        session = await get_session_store().get_session(session_id)
        if session:
            return SessionFlow.from_preferences(path_id, session.get("preferences") or {})
    return SessionFlow(path_id=path_id)


def turn_flow(context: Any) -> SessionFlow:
    path_id = context.metadata.get("mastery_path_id") or ""
    state = context.extension("mastery")
    flow = state.get(FLOW_KEY)
    if not flow or flow.path_id != path_id:
        flow = state[FLOW_KEY] = SessionFlow(path_id=path_id)
    return flow


def turn_step(context: Any, progress: LearningProgress) -> NextStep:
    flow = turn_flow(context)
    flow.sync(progress, normalize_mode(context.metadata.get("mastery_session_mode")))
    return flow.next_step(progress)


async def prepare_flow(context: Any) -> None:
    """Run after submitted answers have settled, before the first prompt."""
    from deeptutor.learning.storage import LearningStore

    path_id = context.metadata["mastery_path_id"]
    session_id = context.session_id or ""
    flow = await load_flow(path_id, session_id)
    state = context.extension("mastery")
    state[FLOW_KEY] = flow
    state["saved_flow"] = flow.dump()
    progress = await asyncio.to_thread(LearningStore().load, path_id)
    if not progress or not progress.modules:
        return
    flow.sync(progress, normalize_mode(context.metadata.get("mastery_session_mode")))
    grade = context.metadata.get("mastery_card_grade") or {}
    # Keep the last miss in review until the learner chooses how to handle it.
    if (
        flow.finished(progress)
        and flow.return_to_study
        and grade.get("is_correct")
        and not grade.get("replayed")
    ):
        flow.sync(progress, STUDY)
        flow.resumed_study = True
        context.metadata["mastery_session_mode"] = STUDY
        context.metadata["mastery_session_mode_changed"] = True
    await save_flow(context, include_mode=flow.resumed_study)


async def save_flow(context: Any, *, include_mode: bool = False) -> None:
    state = context.extension("mastery")
    flow = state.get(FLOW_KEY)
    if (
        not context.session_id
        or not flow
        or flow.path_id != context.metadata.get("mastery_path_id")
    ):
        return
    saved = flow.dump()
    if saved == state.get("saved_flow") and not include_mode:
        return
    from deeptutor.services.session import get_session_store

    update: dict[str, Any] = {FLOW_KEY: saved}
    if include_mode:
        update["mastery_session_mode"] = flow.mode
    await get_session_store().update_session_preferences(context.session_id, update, touch=False)
    state["saved_flow"] = saved
