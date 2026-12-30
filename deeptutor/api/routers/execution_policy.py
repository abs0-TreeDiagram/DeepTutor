"""Only the learner's settings UI can change exec review policy."""

import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict

from deeptutor.services.sandbox import policy
from deeptutor.services.session import get_session_store

router = APIRouter()


class DefaultSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    policy: policy.Policy


class SessionSetting(BaseModel):
    model_config = ConfigDict(extra="forbid")
    policy: policy.Choice


@router.get("")
def get_default():
    return {"policy": policy.choices()[0]}


@router.put("")
def set_default(body: DefaultSetting):
    policy.save(body.policy)
    return get_default()


async def _setting(sid: str, body: SessionSetting | None = None):
    if not sid.strip() or not await get_session_store().get_session(sid):
        raise HTTPException(404, "未找到该对话。")
    if body is not None:
        await asyncio.to_thread(policy.save, body.policy, sid)
    default, choice = await asyncio.to_thread(policy.choices, sid)
    return {"policy": choice, "default_policy": default}


@router.get("/session/{sid}")
async def get_override(sid: str):
    return await _setting(sid)


@router.put("/session/{sid}")
async def set_override(sid: str, body: SessionSetting):
    return await _setting(sid, body)
