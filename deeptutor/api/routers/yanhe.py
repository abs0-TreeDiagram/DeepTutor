"""延河之舟. Only the local administrator may use the signed-in desktop client."""

from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
import shutil
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from deeptutor.multi_user.context import get_current_user
from deeptutor.multi_user.session_handoff import is_loopback_host
from deeptutor.yanhe import classroom, jobs, sources, timing, tutor
from deeptutor.yanhe import library as lib


def _allowed(request: Request):
    # Single-user mode implicitly grants admin. AutoSlides uses the desktop
    # operator's school account, so also check the browser and the proxy host.
    origin = request.headers.get("origin")
    try:
        host = request.headers.get("x-deeptutor-frontend-host") or request.url.hostname
        local = (
            request.client
            and is_loopback_host(request.client.host)
            and is_loopback_host(host or "")
            and (origin is None or is_loopback_host(urlsplit(origin).hostname or ""))
        )
    except ValueError:
        local = False
    if not local or not get_current_user().is_admin:
        raise HTTPException(403, "请用管理员账户在本机打开 localhost 上的延河之舟。")


router = APIRouter(dependencies=[Depends(_allowed)])
router.include_router(classroom.router)
Video = Literal["screen", "camera"]


@contextmanager
def _errors():
    try:
        yield
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(
            400, str(exc)[:350] if type(exc) is ValueError else "请检查输入文件。"
        ) from exc
    except OSError as exc:
        raise HTTPException(409, "读取或写入失败，请检查磁盘空间和文件是否被占用。") from exc


class Name(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=300)
    origin: str | None = Field(None, pattern=r"^\d{1,12}$")
    teacher: str = Field("", max_length=300)
    term: str = Field("", max_length=120)


class Job(BaseModel):
    kind: Literal["screen", "camera", "subtitles", "rebuild", "align"]
    source: Video | None = None
    use_audio: bool = False
    use_frames: bool = False


class TimingChange(BaseModel):
    action: Literal["accept", "adjust", "restore", "discard"]
    revision: int = Field(ge=0)
    delta: float = Field(default=0, ge=-86400, le=86400, allow_inf_nan=False)


class Mark(BaseModel):
    id: str | None = None
    start: float = Field(ge=0, le=864000, allow_inf_nan=False)
    end: float | None = Field(None, ge=0, le=864000, allow_inf_nan=False)
    note: str = Field("", max_length=12000)
    tag: str = Field("", max_length=100)


class Position(BaseModel):
    seconds: float = Field(ge=0, le=864000, allow_inf_nan=False)
    duration: float = Field(0, ge=0, le=864000, allow_inf_nan=False)


class Question(Position):
    question: str = Field(min_length=1, max_length=9000)
    use_frames: bool = False


@router.get("")
def library():
    return lib.listing(lib.root())


@router.get("/status")
async def status():
    return await sources.status()


@router.get("/available")
async def available():
    with _errors():
        return await sources.courses()


@router.post("/courses")
async def create(body: Name):
    with _errors():
        items = await sources.sessions(body.origin) if body.origin else []
        with lib.database(lib.root(), write=True) as db:
            key = lib.course(db, body.title, body.origin, body.teacher, body.term)
            for item in items:
                lib.lecture(db, key, item["title"], item["id"], item["date"])
        return {"id": key}


@router.post("/courses/{cid}/sync")
async def sync(cid: str):
    with _errors():
        folder = lib.root()
        with lib.database(folder) as db:
            origin = lib.get(db, "courses", cid)["origin"]
        if not origin:
            raise ValueError("本地课程请手动添加回放。")
        items = await sources.sessions(origin)
        with lib.database(folder, write=True) as db:
            for item in items:
                lib.lecture(db, cid, item["title"], item["id"], item["date"])
        return {"count": len(items)}


@router.post("/courses/{cid}/lectures")
def add(cid: str, body: Name):
    with _errors(), lib.database(lib.root(), write=True) as db:
        return {"id": lib.lecture(db, cid, body.title)}


@router.get("/courses/{cid}/search")
def search(cid: str, q: str = Query(min_length=1, max_length=200)):
    with _errors(), lib.database(lib.root()) as db:
        return lib.search(db, cid, q)


@router.get("/lectures/{lid}")
def lecture(lid: str):
    with _errors(), lib.database(lib.root()) as db:
        return lib.detail(db, lid)


@router.get("/courses/{cid}/export")
def export(cid: str):
    with _errors(), lib.database(lib.root()) as db:
        c = lib.get(db, "courses", cid)
        items = [
            lib.detail(db, r[0])
            for r in db.execute(
                "SELECT id FROM lectures WHERE course=? ORDER BY date,created", (cid,)
            )
        ]
        return JSONResponse(
            {"format": "yanhe-1", "course": c, "lectures": items},
            headers={
                "Content-Disposition": "attachment; filename=yanhe-course.json",
                "Cache-Control": "no-store",
            },
        )


@router.post("/lectures/{lid}/job")
async def process(lid: str, body: Job):
    with _errors():
        return jobs.enqueue(lib.root(), lid, **body.model_dump())


@router.post("/lectures/{lid}/timing")
def save_timing(lid: str, body: TimingChange):
    with _errors(), lib.database(lib.root(), write=True) as db:
        lib.idle(db, lid)
        row = lib.get(db, "lectures", lid)
        timing.change(db, row, **body.model_dump())
        return {"ok": True}


@router.post("/lectures/{lid}/progress")
def progress(lid: str, body: Position):
    with _errors(), lib.database(lib.root(), write=True) as db:
        if not db.execute("SELECT 1 FROM lectures WHERE id=?", (lid,)).fetchone():
            raise ValueError("课次不存在。")
        db.execute(
            """UPDATE lectures SET position=?,duration=CASE WHEN ? > 0 THEN ? ELSE duration END
                    WHERE id=?""",
            (body.seconds, body.duration, body.duration, lid),
        )
        return {"ok": True}


@router.get("/lectures/{lid}/video/{kind}")
def video(lid: str, kind: Video):
    folder = lib.root()
    with _errors(), lib.database(folder) as db:
        file = lib.media_files(folder, db, lid).get(kind)
        if not file:
            raise HTTPException(404, "录像已移除，请重新下载。")
        return FileResponse(
            file,
            headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
        )


@router.delete("/lectures/{lid}/video/{kind}")
def remove(lid: str, kind: Video):
    folder = lib.root()
    with _errors(), lib.database(folder, write=True) as db:
        lib.idle(db, lid)
        lib.remove_video(db, folder, lid, kind)
        return {"ok": True}


def _save(file: UploadFile, folder: Path, extensions: set[str], max_mib: int):
    name = Path((file.filename or "").replace("\\", "/")).name
    ext = Path(name).suffix.lower()
    if ext not in extensions:
        raise ValueError("不支持这种文件格式。")
    path = folder / (lib.uid() + ext)
    limit = min(max_mib * 1024**2, shutil.disk_usage(folder).free - 300 * 1024**2)
    if (file.size or 0) > limit:
        raise ValueError("文件过大或剩余空间不足，请先移除不再观看的录像。")
    try:
        with path.open("xb") as target:
            while chunk := file.file.read(1024**2):
                if target.tell() + len(chunk) > limit:
                    raise ValueError("文件过大或剩余空间不足。")
                target.write(chunk)
            if not target.tell():
                raise ValueError("所选文件为空。")
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return name, path


@router.post("/courses/{cid}/materials")
def upload_material(cid: str, file: UploadFile):
    from deeptutor.reading.extract import extract_material

    folder = lib.root()
    with _errors():
        with lib.database(folder) as db:
            lib.get(db, "courses", cid)
        name, path = _save(file, folder, {".pdf", ".ppt", ".pptx", ".docx", ".txt", ".md"}, 180)
        try:
            try:
                units = extract_material(path).units
            except Exception:
                # Keep scan-only PDFs available to the learner.
                units = ()
            with lib.database(folder, write=True) as db:
                db.execute(
                    "INSERT INTO materials VALUES(?,?,?,?,?,?)",
                    (lib.uid(), cid, name, path.name, path.stat().st_size, lib.encode(units)),
                )
        except Exception:
            path.unlink(missing_ok=True)
            raise
        return {"pages": len(units)}


@router.get("/materials/{mid}")
def material(mid: str, preview: bool = False):
    folder = lib.root()
    with _errors(), lib.database(folder) as db:
        row = lib.get(db, "materials", mid)
        if preview and row["file"].lower().endswith(".pdf"):
            return FileResponse(
                folder / row["file"], filename=row["name"], media_type="application/pdf",
                content_disposition_type="inline", headers={"X-Content-Type-Options": "nosniff"},
            )
        return FileResponse(
            folder / row["file"], filename=row["name"], media_type="application/octet-stream"
        )


@router.get("/materials/{mid}/pages/{page}")
def material_page(mid: str, page: int):
    with _errors(), lib.database(lib.root()) as db:
        if 1 <= page <= 1_000_000:
            row = db.execute(
                "SELECT json_extract(units, ?) FROM materials WHERE id=?",
                (f"$[{page - 1}]", mid),
            ).fetchone()
            if row and row[0]:
                return {"text": row[0]}
        raise HTTPException(404, "资料已移除或该页没有可读取的文字。")


@router.delete("/materials/{mid}")
def forget_material(mid: str):
    folder = lib.root()
    with _errors(), lib.database(folder, write=True) as db:
        row = lib.get(db, "materials", mid)
        lib.media_path(folder, {**row, "managed": True}).unlink(missing_ok=True)
        db.execute("DELETE FROM materials WHERE id=?", (mid,))
        return {"ok": True}


@router.post("/lectures/{lid}/upload/{kind}")
def upload_media(lid: str, kind: Literal["screen", "camera", "subtitles"], file: UploadFile):
    folder = lib.root()
    with _errors():
        with lib.database(folder) as db:
            lib.get(db, "lectures", lid)
        subtitle = kind == "subtitles"
        _, path = _save(
            file,
            folder,
            {".srt", ".vtt"} if subtitle else {".mp4", ".m4v", ".webm", ".mov"},
            2 if subtitle else 16384,
        )
        keep = False
        try:
            cues = jobs.decode(path) if subtitle else None
            with lib.database(folder, write=True) as db:
                lib.idle(db, lid)
                if subtitle:
                    lib.set_contents(db, lid, cues)
                else:
                    lib.register(db, folder, lid, kind, path, True)
            keep = not subtitle
        finally:
            if not keep:
                path.unlink(missing_ok=True)
        return {"ok": True}


@router.post("/lectures/{lid}/bookmarks")
def mark(lid: str, body: Mark):
    with _errors(), lib.database(lib.root(), write=True) as db:
        lib.set_bookmark(db, lid, body)
        return {"ok": True}


@router.delete("/lectures/{lid}/bookmarks/{mid}")
def unmark(lid: str, mid: str):
    with _errors(), lib.database(lib.root(), write=True) as db:
        db.execute("DELETE FROM bookmarks WHERE lecture=? AND id=?", (lid, mid))
        return {"ok": True}


@router.post("/lectures/{lid}/ask")
async def ask(lid: str, body: Question):
    if not body.question.strip():
        raise HTTPException(400, "请先输入问题。")
    try:
        return await tutor.ask(
            lib.root(), lid, body.seconds, body.question.strip(), body.use_frames
        )
    except ValueError as exc:
        raise HTTPException(400, "请检查课次及提问内容。") from exc
    except Exception as exc:
        raise HTTPException(502, "导师暂时未能回复，请检查模型设置后重试。") from exc


class NoClass(BaseModel):
    no_class: bool = Field(strict=True)


class LectureStatus(BaseModel):
    status: Literal["studied", "no_class", "unmarked"]


@router.post("/lectures/{lid}/status")
def mark_lecture(lid: str, body: LectureStatus):
    with _errors(), lib.database(lib.root(), write=True) as db:
        lib.set_study_status(db, lid, body.status)
        return {"no_class": body.status == "no_class", "studied": body.status == "studied"}


@router.post("/lectures/{lid}/no-class")
def mark_no_class(lid: str, body: NoClass):
    with _errors(), lib.database(lib.root(), write=True) as db:
        lib.set_no_class(db, lid, body.no_class)
        return {"no_class": body.no_class}
