"""Capture the session's objective before grading can advance the path."""

from __future__ import annotations

import asyncio
import logging

from deeptutor.capabilities.mastery.flow import SessionFlow, load_flow
from deeptutor.learning.policy import find_knowledge_point
from deeptutor.learning.storage import LearningStore


def locations(progress, flow: SessionFlow, mode: str, question_id: str) -> list[dict]:
    if not progress or mode not in {"study", "review"}:
        return []
    pending = progress.pending_question
    if question_id and (not pending or pending.question_id != question_id):
        return []
    if pending:
        ids = [q.knowledge_point_id for q in pending.questions or [pending]]
    else:
        flow.sync(progress, mode)
        ids = [flow.next_step(progress).knowledge_point_id]
    return [
        {"id": point.id, "name": point.name}
        for key in dict.fromkeys(ids)
        if key and (point := find_knowledge_point(progress, key)[0])
    ]


async def capture_location(payload: dict, session_id: str) -> list[dict]:
    path_id = payload.get("mastery_path_id")
    mode = payload.get("mastery_session_mode")
    if not path_id or mode not in {"study", "review"}:
        return []
    try:
        question = payload.get("mastery_answer") or payload.get("mastery_skip") or {}
        flow = await load_flow(path_id, session_id)
        progress = await asyncio.to_thread(lambda: LearningStore().load(path_id))
        return locations(progress, flow, mode, question.get("question_id", ""))
    except Exception:
        logging.getLogger(__name__).warning("Could not label the turn", exc_info=True)
        return []
