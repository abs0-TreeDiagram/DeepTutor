"""Private mastery notebooks. Only explicit quotations enter a tutor request."""

from __future__ import annotations

import base64
import json
import sqlite3
import time
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator

from .policy import path_display_name
from .storage import LearningStore


class NoteConflict(ValueError):
    pass


class StudyNote(BaseModel):
    id: UUID
    course: str = ""
    point: str = ""
    origin: str = Field("", max_length=4000)
    title: str = Field("", max_length=256)
    body: str = Field("", max_length=200000)
    image: str = Field("", max_length=4500000)
    quote: str = Field("", max_length=40000)
    markdown: str = Field("", max_length=80000)
    style: Literal["plain", "yellow", "green", "blue", "underline"] = "plain"
    sourceCourse: str = ""
    session: str = Field("", max_length=512)
    message: str = Field("", max_length=512)
    start: int = Field(0, ge=0)
    prefix: str = Field("", max_length=128)
    suffix: str = Field("", max_length=128)
    created: int = Field(0, ge=0)
    updated: int = Field(0, ge=0)

    @model_validator(mode="after")
    def check_content(self) -> StudyNote:
        if not (self.body.strip() or self.image or self.quote.strip() or self.title.strip()):
            raise ValueError("Empty note")
        if self.point and not self.course:
            raise ValueError("Missing course")
        if self.style != "plain" and not self.quote.strip():
            raise ValueError("Missing excerpt")
        if any((self.session, self.message, self.sourceCourse)) and not all(
            (self.session, self.message, self.sourceCourse, self.quote.strip())
        ):
            raise ValueError("Incomplete reference")
        if self.image and not base64.b64decode(self.image, validate=True).startswith(b"\xff\xd8\xff"):
            raise ValueError("Expected a JPEG sketch")
        return self


class StudyNotes:
    def __init__(self, store: LearningStore):
        self.store = store

    @staticmethod
    def _row(row: sqlite3.Row) -> dict:
        return {
            **json.loads(row["data_json"]),
            "id": row["id"],
            "updated": row["updated"],
            "course": row["path_id"] or "",
            "point": row["point_id"] or "",
            "sourceCourse": row["source_path"] or "",
            "session": row["session_id"] or "",
            "message": row["message_id"] or "",
        }

    def read(self, session: str = "") -> dict:
        with self.store._connect() as conn:
            conn.execute("BEGIN")
            if session:
                rows = conn.execute(
                    "SELECT * FROM mastery_notes WHERE session_id=? ORDER BY updated DESC", (session,)
                )
                return {"entries": [self._row(row) for row in rows]}
            catalog = []
            for row in conn.execute(
                "SELECT p.state_json, p.revision FROM mastery_paths p "
                "JOIN mastery_topic_meta m ON m.path_id=p.path_id ORDER BY p.updated_at DESC"
            ):
                progress = self.store._progress_from_row(row)
                catalog.append({
                    "id": progress.book_id,
                    "name": path_display_name(progress),
                    "points": [
                        {"id": p.id, "name": p.name, "module": m.name}
                        for m in progress.modules for p in m.knowledge_points
                    ],
                })
            rows = conn.execute("SELECT * FROM mastery_notes ORDER BY updated DESC")
            return {"entries": [self._row(row) for row in rows], "catalog": catalog}

    def save(self, note: StudyNote) -> dict:
        key = str(note.id)
        with self.store._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM mastery_notes WHERE id=?", (key,)).fetchone()
            if (row["updated"] if row else 0) != note.updated:
                raise NoteConflict("笔记已变更，请刷新后重试。")
            data = note.model_dump(mode="json", exclude={
                "id", "course", "point", "sourceCourse", "session", "message", "updated",
            })
            if row:
                old = self._row(row)
                if any(old[k] != getattr(note, k) for k in (
                    "quote", "markdown", "start", "prefix", "suffix",
                    "sourceCourse", "session", "message", "origin", "created",
                )):
                    raise NoteConflict("原文或关联已变更，请刷新笔记。")
            if note.course:
                course = conn.execute(
                    "SELECT state_json, revision FROM mastery_paths WHERE path_id=?", (note.course,)
                ).fetchone()
                if not course:
                    raise NoteConflict("课程已移除，请重新选择归属。")
                progress = self.store._progress_from_row(course)
                names = [path_display_name(progress)]
                if note.point:
                    pair = next(((m.name, p.name) for m in progress.modules
                                 for p in m.knowledge_points if p.id == note.point), None)
                    if pair is None:
                        raise NoteConflict("知识点已移除，请重新选择归属。")
                    names.extend(pair)
                if not row and not data["origin"]:
                    data["origin"] = " / ".join(names)[:4000]
            if not row and note.sourceCourse and not conn.execute(
                "SELECT 1 FROM mastery_path_sessions WHERE path_id=? AND session_id=?",
                (note.sourceCourse, note.session),
            ).fetchone():
                raise NoteConflict("原会话与课程不匹配，请刷新后重试。")
            now = max(int(time.time() * 1000), note.updated + 1)
            data["created"] = data["created"] or now
            conn.execute(
                """INSERT INTO mastery_notes
                   (id,path_id,point_id,source_path,session_id,message_id,data_json,updated)
                   VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                   path_id=excluded.path_id, point_id=excluded.point_id,
                   data_json=excluded.data_json, updated=excluded.updated""",
                (key, note.course or None, note.point or None, note.sourceCourse or None,
                 note.session or None, note.message or None, json.dumps(data, ensure_ascii=False), now),
            )
            result = self._row(conn.execute("SELECT * FROM mastery_notes WHERE id=?", (key,)).fetchone())
            conn.commit()
            return result

    def remove(self, key: UUID, updated: int) -> None:
        with self.store._connect() as conn:
            if not conn.execute(
                "DELETE FROM mastery_notes WHERE id=? AND updated=?", (str(key), updated)
            ).rowcount:
                raise NoteConflict("笔记已变更，请刷新后重试。")

    def detach(self, missing: set[tuple[str, str]]) -> None:
        with self.store._connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.executemany(
                "UPDATE mastery_notes SET session_id=NULL,message_id=NULL,source_path=NULL "
                "WHERE session_id=? AND message_id=?", missing,
            )
            conn.commit()
