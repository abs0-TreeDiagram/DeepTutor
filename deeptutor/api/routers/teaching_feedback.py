"""Capture and review teaching feedback outside the conversation."""

from __future__ import annotations

import asyncio
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from deeptutor.multi_user.context import get_current_user
from deeptutor.services import feedback_review
from deeptutor.services import teaching_feedback as feedback
from deeptutor.services.session import get_session_store

router = APIRouter()


class FeedbackSelection(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    session: str = Field(min_length=1, max_length=256)
    message: str = Field(min_length=1, max_length=256)
    quote: str = Field(min_length=1, max_length=12000)
    rating: Literal["good", "bad"]


class FeedbackChange(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    rating: Literal["good", "bad"] | None = None
    reason: str | None = Field(None, max_length=2000)


class FeedbackSchedule(BaseModel):
    enabled: bool


def _admin():
    if not get_current_user().is_admin:
        raise HTTPException(403, "Only the administrator can run the local Codex CLI.")


@router.get("")
async def list_feedback(
    offset: int = Query(0, ge=0), report_offset: int = Query(0, ge=0)
):
    data = await asyncio.to_thread(feedback.overview, feedback.database(), offset, report_offset)
    return {**data, "can_review": get_current_user().is_admin}


@router.post("")
async def mark_feedback(body: FeedbackSelection):
    try:
        context = await feedback.snapshot(get_session_store(), body.session, body.message)
    except LookupError as exc:
        raise HTTPException(404, "Assistant message not found") from exc
    return await asyncio.to_thread(
        feedback.record, feedback.database(), context=context, **body.model_dump()
    )


@router.put("/schedule")
async def schedule_feedback(body: FeedbackSchedule):
    _admin()
    await asyncio.to_thread(feedback.set_schedule, feedback.database(), body.enabled)
    return {"enabled": body.enabled}


@router.post("/review")
async def review_feedback():
    _admin()
    return {"started": await feedback_review.launch(feedback.database())}


@router.get("/{sample_id}")
async def feedback_detail(sample_id: int):
    try:
        return await asyncio.to_thread(feedback.detail, feedback.database(), sample_id)
    except LookupError as exc:
        raise HTTPException(404, "Feedback not found") from exc


async def _edit(sample_id: int, change: dict | None):
    try:
        await asyncio.to_thread(feedback.edit, feedback.database(), sample_id, change)
    except LookupError as exc:
        raise HTTPException(404, "Feedback not found") from exc
    return {"id": sample_id}


@router.patch("/{sample_id}")
async def change_feedback(sample_id: int, body: FeedbackChange):
    return await _edit(sample_id, body.model_dump(exclude_none=True))


@router.delete("/{sample_id}")
async def withdraw_feedback(sample_id: int):
    return await _edit(sample_id, None)
