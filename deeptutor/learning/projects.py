"""Optional projects. Only a learner-selected graded version authorizes review."""

from __future__ import annotations

from typing import Any

from deeptutor.learning.models import KnowledgePoint, LearningProgress, ProjectMastery
from deeptutor.learning.policy import find_knowledge_point
from deeptutor.learning.review_strategy import scheduler_for_progress
from deeptutor.learning.storage import LearningStore, LearningTransaction


def _project(progress: LearningProgress, kp_id: str) -> KnowledgePoint:
    kp = find_knowledge_point(progress, kp_id)[0]
    if not kp or not kp.project:
        raise KeyError(kp_id)
    return kp


def get_project(
    store: LearningStore, path_id: str, kp_id: str
) -> tuple[LearningProgress, KnowledgePoint]:
    progress = store.load(path_id)
    if progress is None:
        raise KeyError(path_id)
    return progress, _project(progress, kp_id)


def _change_mastery(
    store: LearningStore, path_id: str, kp_id: str, confirmation: ProjectMastery | None
) -> LearningProgress:
    with store.transaction(path_id) as tx:
        return change_mastery_in_transaction(tx, kp_id, confirmation)


def change_mastery_in_transaction(
    tx: LearningTransaction, kp_id: str, confirmation: ProjectMastery | None
) -> LearningProgress:
    """Commit a selected review version in the same transaction as its project workspace."""
    from deeptutor.learning.service import LearningService, PendingOverrideConflict

    progress = tx.progress
    kp = _project(progress, kp_id)
    previous = progress.project_mastery.get(kp_id)
    if confirmation:
        if not kp.project.review:
            raise ValueError("该项目无需复习。")
        if previous and confirmation.version_id == previous.version_id:
            if previous.anchors != confirmation.anchors:
                raise ValueError("该版本的评阅依据已变化，请重新提交为新版本。")
            return progress
    elif not previous:
        return progress
    try:
        LearningService._close_unanswered_targets(tx, {kp_id})
    except PendingOverrideConflict as exc:
        raise ValueError("请先完成已提交的复习题判分。") from exc
    progress.repetition_states.pop(kp_id, None)
    progress.deferred_objectives.pop(kp_id, None)
    progress.project_mastery.pop(kp_id, None)
    scheduler = scheduler_for_progress(progress)
    if confirmation:
        progress.project_mastery[kp_id] = confirmation
        if confirmation.anchors:
            progress.repetition_states[kp_id] = scheduler.get_initial_state(
                kp.type, now=confirmation.confirmed_at, desired_retention=progress.desired_retention
            )
    progress.review_queue = scheduler.build_review_queue(progress)
    tx.emit(
        "project.confirmed" if confirmation else "project.revoked",
        {
            "knowledge_point_id": kp_id,
            "version_id": confirmation.version_id if confirmation else "",
        },
    )
    return progress


def set_project_mastery(
    store: LearningStore, path_id: str, kp_id: str, *, version_id: str, anchors: list[dict]
) -> LearningProgress:
    """Internal only. The workspace checks submission, grading and anchor provenance."""
    selected = ProjectMastery(version_id=version_id, anchors=anchors)
    if not version_id.strip() or any(
        not item.location.strip() or not item.quote.strip() for item in selected.anchors
    ):
        raise ValueError("请提供已评分版本及可定位的原文。")
    return _change_mastery(store, path_id, kp_id, selected)


def revoke_project_mastery(store: LearningStore, path_id: str, kp_id: str) -> LearningProgress:
    return _change_mastery(store, path_id, kp_id, None)


def reconcile_projects(progress: LearningProgress, modules) -> set[str]:
    """Retire detached IDs and withdraw reminders when review is switched off."""
    old = {kp.id for m in progress.modules for kp in m.knowledge_points if kp.project}
    current = {kp.id: kp for m in modules for kp in m.knowledge_points if kp.project}
    progress.retired_project_ids = sorted(
        set(progress.retired_project_ids) | (old - current.keys())
    )
    withdrawn = {key for key in old if key not in current or not current[key].project.review}
    for key in withdrawn:
        progress.project_mastery.pop(key, None)
        progress.repetition_states.pop(key, None)
        progress.deferred_objectives.pop(key, None)
    if withdrawn:
        progress.review_queue = [
            task for task in progress.review_queue if task.knowledge_point_id not in withdrawn
        ]
    for kp in current.values():
        kp.assessment_capacity = None
    return withdrawn


def project_packet(progress: LearningProgress, kp_id: str) -> dict[str, Any] | None:
    """Project evidence cannot fall through to a PDF, even on a source-grounded path."""
    from deeptutor.learning.lesson_evidence import LessonUnavailable

    kp = find_knowledge_point(progress, kp_id)[0]
    if not kp or not kp.project:
        return None
    confirmation = progress.project_mastery.get(kp_id)
    if not kp.project.review or not confirmation:
        raise LessonUnavailable(
            "This optional project has no learner-selected review version. "
            "Use the project workspace for discussion. Continue the main path."
        )
    if not confirmation.anchors:
        raise LessonUnavailable(
            "The selected version has no reliable review passages. Inform the learner, "
            "skip this project and continue other reviews. Do not substitute textbook content."
        )
    return {
        "project_version": confirmation.version_id,
        "project_confirmed_at": confirmation.confirmed_at,
        "knowledge_point_id": kp_id,
        "sources": [
            {"ref": {}, "location": anchor.location, "text": anchor.quote}
            for anchor in confirmation.anchors
        ],
    }
