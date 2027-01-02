"""Manual, lecture-by-lecture outline updates for a linked mastery path."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
import time
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from deeptutor.api.routers.mastery_path import (
    TopicSourceRequest,
    _topic_payload,
    _topic_sources,
    _validate_book_id,
)
from deeptutor.core.turn_request import LLMSelection
from deeptutor.learning.models import (
    ClassroomLink,
    KnowledgePoint,
    LearningModule,
    LectureAnchor,
    TopicMetadata,
    TopicSourceKind,
)
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import ArchivedTopicError, LearningStore, PathLeaseConflictError

from . import classroom_writer as writer
from . import jobs
from . import library as lib

router = APIRouter(prefix="/classroom")
_tasks: set[asyncio.Task] = set()
_TIMEOUT = 480


class CreateClassroom(BaseModel):
    course_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    sources: list[TopicSourceRequest] = Field(default_factory=list, max_length=16)
    llm_selection: LLMSelection | None = None


class UpdateClassroom(BaseModel):
    engine: Literal["tutor", "codex"]
    use_frames: bool = False
    lecture_id: str | None = Field(None, pattern=r"^[0-9a-f]{32}$")
    llm_selection: LLMSelection | None = None


@router.post("")
def create(body: CreateClassroom):
    if any(s.kind not in {TopicSourceKind.FILE, TopicSourceKind.KNOWLEDGE_BASE} for s in body.sources):
        raise HTTPException(422, "请从知识库中选择参考资料。")
    try:
        with lib.database(lib.root()) as db:
            course = lib.get(db, "courses", body.course_id)
    except ValueError as exc:
        raise HTTPException(404, "找不到关联课程。") from exc
    store = LearningStore()
    pid = "topic_" + lib.uid()
    name = course["title"].strip()[:120] or "课堂精通之路"
    goal = f"按延河之舟《{name}》的课次学习与复习。"
    sources = _topic_sources([
        TopicSourceRequest(kind=TopicSourceKind.GOAL, label="课堂学习", excerpt=goal),
        *body.sources,
    ])
    LearningService(store).create_topic(
        pid, name=name, modules=[], sources=sources,
        metadata=TopicMetadata(path_id=pid, goal=goal, emoji="🎓", map_seed=store._default_map_seed(pid)),
        classroom=ClassroomLink(
            course_id=course["id"],
            llm_selection=body.llm_selection.model_dump() if body.llm_selection else None,
        ),
    )
    return _topic_payload(store, pid)


def _path(store: LearningStore, pid: str):
    _validate_book_id(pid)
    progress = store.load(pid)
    if not progress or not progress.classroom:
        raise HTTPException(404, "找不到课堂精通之路。")
    return progress


def _lessons(db, cid):
    """Use the same order as the player, including all in-place marks."""
    return {
        r["id"]: (index, bool(r["studied"]))
        for index, r in enumerate(db.execute(
            """SELECT id, EXISTS(SELECT 1 FROM studied WHERE lecture=lectures.id)
              AND NOT EXISTS(SELECT 1 FROM no_class WHERE lecture=lectures.id) AS studied
              FROM lectures WHERE course=? ORDER BY date,created""", (cid,)
        ), 1)
    }


def _job(db, pid):
    db.execute("""CREATE TABLE IF NOT EXISTS classroom_updates(
        path TEXT PRIMARY KEY, token TEXT, updated REAL, job TEXT)""")
    row = db.execute("SELECT * FROM classroom_updates WHERE path=?", (pid,)).fetchone()
    if not row:
        return {"engine": "tutor", "running": False, "total": 0, "done": 0, "errors": []}
    job = json.loads(row["job"])
    if job["running"] and row["updated"] < time.time() - _TIMEOUT - 75:
        job["running"] = False
        job["errors"].append({"message": "上次更新中断，已加入的章节保留。"})
    return job


def _status(db, progress):
    link = progress.classroom
    done = {x.lecture_id for x in link.chapters.values()}
    lessons = _lessons(db, link.course_id)
    pending = [
        lid for lid, (_, ready) in lessons.items()
        if ready and lid not in done
    ]
    job = _job(db, progress.book_id)
    for error in job["errors"]:
        if error.get("lecture_id") in lessons:
            error["number"] = lessons[error["lecture_id"]][0]
    return {
        "pending": pending,
        "revision": progress.version,
        "job": job,
    }


@router.get("/{pid}")
def status(pid: str):
    progress = _path(LearningStore(), pid)
    with lib.database(lib.root()) as db:
        return _status(db, progress)


def _claim(folder, store, pid, body):
    progress = _path(store, pid)
    if store.is_topic_archived(pid):
        raise HTTPException(409, "请先恢复已归档的课程。")
    token = lib.uid()
    with lib.database(folder, write=True) as db:
        snapshot = _status(db, progress)
        if snapshot["job"]["running"]:
            raise HTTPException(409, "大纲正在更新，请稍后查看。")
        pending = snapshot["pending"]
        if body.lecture_id is not None:
            pending = [lid for lid in pending if lid == body.lecture_id]
        if not pending:
            raise HTTPException(409, "没有待加入的已学完课次。")
        failures = [
            error for error in snapshot["job"]["errors"]
            if error.get("lecture_id") in snapshot["pending"] and error["lecture_id"] not in pending
        ]
        job = {
            "engine": body.engine, "running": True, "total": len(pending),
            "done": 0, "errors": failures,
        }
        db.execute("INSERT OR REPLACE INTO classroom_updates VALUES(?,?,?,?)",
                   (pid, token, time.time(), lib.encode(job)))
    return token, progress.classroom, pending, {**snapshot, "job": job}


def _owned(db, pid, token):
    return db.execute(
        "SELECT 1 FROM classroom_updates WHERE path=? AND token=?", (pid, token)
    ).fetchone() is not None


def _report(folder, pid, token, job):
    with lib.database(folder, write=True) as db:
        db.execute("UPDATE classroom_updates SET updated=?,job=? WHERE path=? AND token=?",
                   (time.time(), lib.encode(job), pid, token))


def _read(folder, pid, token, store, cid, lid, frames):
    progress = _path(store, pid)
    if (progress.classroom.course_id != cid or store.is_topic_archived(pid)
            or any(a.lecture_id == lid for a in progress.classroom.chapters.values())):
        raise writer.OutlineError("关联或学习状态已修改，请刷新。")
    with lib.database(folder) as db:
        if not _owned(db, pid, token):
            raise writer.OutlineError("已由新的更新任务接管。")
        lecture = lib.playback(db, lid, include_source=True)
        if lecture["course"] != cid or not lib.is_studied(db, lid):
            raise writer.OutlineError("本讲已取消学完标记。")
        materials = jobs.materials(db, cid)
        files = lib.media_files(folder, db, lid) if frames else {}
    return lecture, materials, files.get("screen") or files.get("camera")


def _commit(folder: Path, store: LearningStore, pid: str, token: str, lecture: dict, points):
    """Take the path lease only for the merge. A live tutor must never be cancelled."""
    cid, lid = lecture["course"], lecture["id"]
    lease = "classroom-" + token
    store.acquire_path_lease(pid, "__classroom__", lease, bind_session=False, create_unbound_path=False)
    try:
        with lib.database(folder, write=True) as db:
            order = _lessons(db, cid)
            if not _owned(db, pid, token) or not order.get(lid, (0, False))[1]:
                raise writer.OutlineError("课次状态已变化，未写入本讲。")
            if lib.get(db, "lectures", lid)["revision"] != lecture["revision"]:
                raise writer.OutlineError("字幕或时间线已更新，请重试本讲。")
            with store.transaction(pid) as tx:
                progress = tx.progress
                link = progress.classroom
                if not link or link.course_id != cid:
                    raise writer.OutlineError("关联的课程已更改。")
                if any(a.lecture_id == lid for a in link.chapters.values()):
                    return
                # Neither order nor caption revision forms part of a durable ID.
                mid = f"{pid}_m{lib.uid()}"
                number = order[lid][0]
                chapter = LearningModule(id=mid, name=f"第 {number} 讲", order=number - 1)
                anchor = LectureAnchor(lecture_id=lid)
                for i, point in enumerate(points):
                    kp = KnowledgePoint(
                        id=f"{mid}_kp{i}", module_id=mid, name=point.name, type=point.type,
                        assessment_capacity=point.assessment_capacity,
                    )
                    cue = lecture["cues"][point.cue - 1]
                    anchor.starts[kp.id] = cue.get("sourceStart", cue["start"])
                    chapter.knowledge_points.append(kp)
                    progress.knowledge_types[kp.id] = kp.type
                link.chapters[mid] = anchor
                progress.modules.append(chapter)
                for module in progress.modules:
                    attached = link.chapters.get(module.id)
                    if attached and attached.lecture_id in order:
                        position = order[attached.lecture_id][0]
                        module.name = f"第 {position} 讲"
                        module.order = position - 1
                    else:
                        module.order += len(order)
                progress.modules.sort(key=lambda m: m.order)
                for index, module in enumerate(progress.modules):
                    module.order = index
                if not progress.current_module_id:
                    progress.current_module_id = mid
                    progress.current_kp_index = 0
                tx.emit("topic.classroom_added", {"module_id": mid, "lecture_id": lid})
    finally:
        store.release_path_lease(pid, turn_id=lease)


async def _run(folder, store, pid, token, link, pending, job, body):
    selection = link.llm_selection
    if "llm_selection" in body.model_fields_set:
        selection = body.llm_selection.model_dump() if body.llm_selection else None
    try:
        for lid in pending:
            error = ""
            try:
                if not await asyncio.to_thread(store.exists, pid) or await asyncio.to_thread(
                    store.is_topic_archived, pid
                ):
                    break
                data = await asyncio.to_thread(
                    _read, folder, pid, token, store, link.course_id, lid, body.use_frames
                )
                lecture, materials, video = data
                points = await asyncio.wait_for(
                    writer.generate(lecture, materials, body.engine, selection, video), _TIMEOUT
                )
                await asyncio.to_thread(_commit, folder, store, pid, token, lecture, points)
            except (KeyError, HTTPException, ArchivedTopicError):
                break
            except writer.OutlineError as exc:
                error = str(exc)
            except PathLeaseConflictError:
                error = "导师正在处理本课程，请在回复结束后重试本讲。"
            except asyncio.TimeoutError:
                error = "处理超时，请重试本讲。"
            except Exception:
                label = "Codex" if body.engine == "codex" else "导师模型"
                error = f"未能加入本讲，请检查{label}和课程资料后重试。"
            if error:
                job["errors"].append({"lecture_id": lid, "message": error})
            job["done"] += 1
            await asyncio.to_thread(_report, folder, pid, token, job)
    finally:
        job["running"] = False
        await asyncio.to_thread(_report, folder, pid, token, job)


@router.post("/{pid}")
async def update(pid: str, body: UpdateClassroom):
    folder, store = lib.root(), LearningStore()
    token, link, pending, state = await asyncio.to_thread(_claim, folder, store, pid, body)
    task = asyncio.create_task(_run(folder, store, pid, token, link, pending, state["job"], body))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return state
