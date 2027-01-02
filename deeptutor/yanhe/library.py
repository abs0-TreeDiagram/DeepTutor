"""A workspace-local lecture library. Media has a separate, replaceable lifetime."""

from __future__ import annotations

from contextlib import closing, contextmanager
import json
import math
from pathlib import Path
import re
import sqlite3
import time
from uuid import uuid4

from deeptutor.utils.secret_files import ensure_private_directory, ensure_private_file

from . import timing


def root() -> Path:
    from deeptutor.multi_user.paths import get_current_path_service

    return get_current_path_service().get_user_root() / "yanhe"


def uid():
    return uuid4().hex


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False)


def clock(t):
    n = int(t)
    return f"{n // 60:02d}:{n % 60:02d}"


@contextmanager
def database(folder: Path, *, write=False):
    ensure_private_directory(folder)
    path = folder / "lectures.db"
    with closing(sqlite3.connect(path, timeout=10)) as db:
        db.row_factory = sqlite3.Row
        ensure_private_file(path)
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS courses (
          id TEXT PRIMARY KEY, origin TEXT UNIQUE, title TEXT, teacher TEXT, term TEXT, created REAL
        );
        CREATE TABLE IF NOT EXISTS lectures (
          id TEXT PRIMARY KEY, course TEXT REFERENCES courses(id), origin TEXT, title TEXT, date TEXT,
          position REAL DEFAULT 0, duration REAL DEFAULT 0, cues TEXT DEFAULT '[]',
          chapters TEXT DEFAULT '[]', warnings TEXT DEFAULT '[]', revision INTEGER DEFAULT 0,
          created REAL, UNIQUE(course,origin)
        );
        CREATE TABLE IF NOT EXISTS caption_timing (
          lecture TEXT PRIMARY KEY REFERENCES lectures(id) ON DELETE CASCADE,
          applied TEXT, proposal TEXT
        );
        CREATE TABLE IF NOT EXISTS no_class (
          lecture TEXT PRIMARY KEY REFERENCES lectures(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS studied (
          lecture TEXT PRIMARY KEY REFERENCES lectures(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS media (
          lecture TEXT REFERENCES lectures(id), kind TEXT, file TEXT, managed INTEGER,
          size INTEGER, PRIMARY KEY(lecture,kind)
        );
        CREATE TABLE IF NOT EXISTS materials (
          id TEXT PRIMARY KEY, course TEXT REFERENCES courses(id), name TEXT, file TEXT, size INTEGER, units TEXT
        );
        CREATE TABLE IF NOT EXISTS bookmarks (
          id TEXT PRIMARY KEY, lecture TEXT REFERENCES lectures(id), start REAL, end REAL, note TEXT, tag TEXT
        );
        CREATE TABLE IF NOT EXISTS turns (
          id INTEGER PRIMARY KEY, lecture TEXT REFERENCES lectures(id), position REAL,
          question TEXT, answer TEXT, refs TEXT, created REAL
        );
        CREATE TABLE IF NOT EXISTS jobs (
          lecture TEXT PRIMARY KEY, token TEXT, kind TEXT, progress INTEGER,
          state TEXT, error TEXT, updated REAL
        );
        """)
        with db:
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db


def get(db, table, key):
    if table not in {"courses", "lectures", "materials"}:
        raise ValueError("无效记录。")
    row = db.execute(f"SELECT * FROM {table} WHERE id=?", (key,)).fetchone()
    if not row:
        raise ValueError("当前工作区找不到这项记录。")
    return dict(row)


def course(db, title, origin=None, teacher="", term=""):
    if origin:
        row = db.execute("SELECT id FROM courses WHERE origin=?", (origin,)).fetchone()
        if row:
            return row[0]
    key = uid()
    db.execute(
        "INSERT INTO courses VALUES(?,?,?,?,?,?)", (key, origin, title, teacher, term, time.time())
    )
    return key


def lecture(db, cid, title, origin=None, date=""):
    get(db, "courses", cid)
    key = uid()
    db.execute(
        """INSERT INTO lectures (id,course,origin,title,date,created) VALUES(?,?,?,?,?,?)
        ON CONFLICT(course,origin) DO UPDATE SET title=excluded.title,date=excluded.date""",
        (key, cid, origin, title, date, time.time()),
    )
    if origin:
        return db.execute(
            "SELECT id FROM lectures WHERE course=? AND origin=?", (cid, origin)
        ).fetchone()[0]
    return key


def media_path(folder, row):
    if not row["managed"]:
        return Path(row["file"])
    name = row["file"]
    if not re.fullmatch(r"[0-9a-f]{32}\.[a-z0-9]{1,8}", name):
        raise ValueError("录像文件名无效。")
    return folder / name


def media_files(folder, db, lid):
    return {
        row["kind"]: media_path(folder, row)
        for row in db.execute("SELECT * FROM media WHERE lecture=?", (lid,))
        if media_path(folder, row).is_file()
    }


def register(db, folder, lid, kind, path, managed):
    get(db, "lectures", lid)
    current = db.execute("SELECT * FROM media WHERE lecture=? AND kind=?", (lid, kind)).fetchone()
    if current and media_path(folder, current).is_file():
        raise ValueError("该画面已下载。如需更换，请先移除已有视频。")
    if managed and path.parent != folder:
        raise ValueError("视频位置无效。")
    db.execute(
        "INSERT OR REPLACE INTO media VALUES(?,?,?,?,?)",
        (lid, kind, path.name if managed else str(path), int(managed), path.stat().st_size),
    )


def remove_video(db, folder, lid, kind):
    # Only delete a generated file name in our private directory. Linked files are detached.
    row = db.execute("SELECT * FROM media WHERE lecture=? AND kind=?", (lid, kind)).fetchone()
    if row and row["managed"]:
        media_path(folder, row).unlink(missing_ok=True)
    db.execute("DELETE FROM media WHERE lecture=? AND kind=?", (lid, kind))
    # A pending estimate refers to the exact recording that was just removed.
    if (timing.read(db, lid)["proposal"] or {}).get("source") == kind:
        row = get(db, "lectures", lid)
        timing.change(db, row, revision=row["revision"], action="discard")


def job(db, lid):
    row = db.execute(
        "SELECT kind,progress,state,error,updated FROM jobs WHERE lecture=?", (lid,)
    ).fetchone()
    if not row:
        return None
    result = dict(row)
    if result["state"] == "running" and result["updated"] < time.time() - 1800:
        result.update(state="failed", error="上次任务中断，可以重试。")
    return result


def idle(db, lid):
    if (job(db, lid) or {}).get("state") == "running":
        raise ValueError("本节课正在处理，请等待任务结束。")


def set_no_class(db, lid: str, value: bool):
    """Keep local labels separate from the metadata refreshed by course sync."""
    get(db, "lectures", lid)
    if value:
        db.execute("DELETE FROM studied WHERE lecture=?", (lid,))
        db.execute("INSERT OR IGNORE INTO no_class(lecture) VALUES(?)", (lid,))
    else:
        db.execute("DELETE FROM no_class WHERE lecture=?", (lid,))


def is_studied(db, lid: str) -> bool:
    return db.execute("SELECT 1 FROM studied WHERE lecture=?", (lid,)).fetchone() is not None


def set_study_status(db, lid: str, status: str):
    """Replace the local mark atomically, retaining older no_class records."""
    if status not in ("studied", "no_class", "unmarked"):
        raise ValueError("无效的学习状态。")
    set_no_class(db, lid, status == "no_class")
    if status == "studied":
        db.execute("INSERT OR IGNORE INTO studied(lecture) VALUES(?)", (lid,))
    elif status == "unmarked":
        db.execute("DELETE FROM studied WHERE lecture=?", (lid,))


def listing(folder):
    with database(folder) as db:
        courses = [dict(r) for r in db.execute("SELECT * FROM courses ORDER BY created DESC")]
        for c in courses:
            cid = c["id"]
            c["materials"] = [
                dict(r)
                for r in db.execute(
                    "SELECT id,name,size,json_array_length(units) AS pages FROM materials WHERE course=?",
                    (cid,),
                )
            ]
            c["lectures"] = []
            for r in db.execute(
                """SELECT id,origin,title,date,position,duration,
                EXISTS (SELECT 1 FROM no_class WHERE lecture=lectures.id) AS no_class,
                EXISTS (SELECT 1 FROM studied WHERE lecture=lectures.id) AS studied,
                json_array_length(cues) AS lines,json_array_length(chapters) AS topics
                FROM lectures WHERE course=? ORDER BY date,created""",
                (cid,),
            ):
                d = dict(r)
                lid = d["id"]
                d["no_class"] = bool(d["no_class"])
                d["studied"] = bool(d["studied"])
                d["media"] = {
                    m["kind"]: {"size": m["size"], "managed": bool(m["managed"])}
                    for m in db.execute("SELECT * FROM media WHERE lecture=?", (lid,))
                    if media_path(folder, m).is_file()
                }
                d["job"] = job(db, lid)
                c["lectures"].append(d)
            c["bookmarks"] = [
                dict(r)
                for r in db.execute(
                    """SELECT b.* FROM bookmarks b JOIN lectures l ON b.lecture=l.id
                WHERE l.course=? ORDER BY l.date,l.created,b.start""",
                    (cid,),
                )
            ]
        return courses


def playback(db, lid, *, include_source=False):
    """A tutor reads the same times as the player, including across lectures."""
    item = get(db, "lectures", lid)
    for field in ("cues", "chapters", "warnings"):
        item[field] = json.loads(item[field])
    item["timing"] = timing.read(db, lid)
    timing.project(
        item["cues"], item["chapters"], item["timing"]["applied"], include_source=include_source
    )
    return item


def detail(db, lid):
    item = playback(db, lid, include_source=True)
    item["studied"] = is_studied(db, lid)
    item["no_class"] = (
        db.execute("SELECT 1 FROM no_class WHERE lecture=?", (lid,)).fetchone() is not None
    )
    item["turns"] = [
        {**dict(r), "refs": json.loads(r["refs"])}
        for r in db.execute("SELECT * FROM turns WHERE lecture=? ORDER BY id", (lid,))
    ]
    item["bookmarks"] = [
        dict(r)
        for r in db.execute("SELECT * FROM bookmarks WHERE lecture=? ORDER BY start", (lid,))
    ]
    return item


def set_contents(db, lid, cues, chapters=(), warnings=(), revision=None):
    prev = db.execute("SELECT revision,cues FROM lectures WHERE id=?", (lid,)).fetchone()
    if not prev or (revision is not None and prev[0] != revision):
        raise ValueError("字幕已经变更，请重新构建。")
    if revision is None:

        def original(rows):
            return [(c["start"], c["end"], c["text"]) for c in rows]

        if original(json.loads(prev[1])) == original(cues):
            return
        db.execute("DELETE FROM caption_timing WHERE lecture=?", (lid,))
        db.execute("DELETE FROM jobs WHERE lecture=? AND kind='align'", (lid,))
    db.execute(
        """UPDATE lectures SET cues=?,chapters=?,warnings=?,revision=revision+1 WHERE id=?""",
        (encode(cues), encode(chapters), encode(warnings), lid),
    )


def cue_text(cue):
    return (cue.get("corrected") or cue["text"]) + (
        "【板书】" + cue["board"] if cue.get("board") else ""
    )


def search(db, cid, query, limit=32):
    """Search both transcript versions, outlines, bookmarks and indexed courseware."""
    q = query.strip().casefold()
    if not q:
        return []
    hits = []

    def add(lid, title, start, text, kind, **location):
        i = text.casefold().find(q)
        if i >= 0 and len(hits) < limit:
            hits.append(
                dict(
                    lecture=lid,
                    title=title,
                    start=start,
                    kind=kind,
                    text=text[max(0, i - 46) : i + 96],
                    **location,
                )
            )

    for row in db.execute(
        "SELECT id,title,cues,chapters FROM lectures WHERE course=? ORDER BY date,created", (cid,)
    ):
        lid, title = row["id"], row["title"]
        for b in db.execute("SELECT * FROM bookmarks WHERE lecture=?", (lid,)):
            add(lid, title, b["start"], b["tag"] + " " + b["note"], "书签")
        cues, chapters = json.loads(row["cues"]), json.loads(row["chapters"])
        timing.project(cues, chapters, timing.read(db, lid)["applied"])
        for ch in chapters:
            for node in (ch, *ch.get("children", [])):
                add(
                    lid, title, node["start"], node["title"] + " " + node.get("summary", ""), "大纲"
                )
        for cue in cues:
            content = cue_text(cue)
            add(
                lid,
                title,
                cue["start"],
                content if q in content.casefold() else cue["text"],
                "字幕",
            )
            if len(hits) >= limit:
                return hits
    for r in db.execute("SELECT id,name,units FROM materials WHERE course=?", (cid,)):
        for i, unit in enumerate(json.loads(r["units"]), 1):
            add(None, r["name"], 0, unit, f"资料 · 第 {i} 页或段", material=r["id"], page=i)
    return hits


def set_bookmark(db, lid, body):
    get(db, "lectures", lid)
    if not math.isfinite(body.start) or (
        body.end is not None and (not math.isfinite(body.end) or body.end < body.start)
    ):
        raise ValueError("书签结束时间应晚于起点。")
    if body.id:
        cur = db.execute(
            "UPDATE bookmarks SET start=?,end=?,note=?,tag=? WHERE id=? AND lecture=?",
            (body.start, body.end, body.note, body.tag, body.id, lid),
        )
        if not cur.rowcount:
            raise ValueError("书签不存在。")
    else:
        db.execute(
            "INSERT INTO bookmarks VALUES (?,?,?,?,?,?)",
            (uid(), lid, body.start, body.end, body.note, body.tag),
        )
