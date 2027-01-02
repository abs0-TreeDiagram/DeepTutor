"""Background operations for one lecture, never holding a transaction over an API call."""

import asyncio
from contextlib import suppress
import json
import logging
from pathlib import Path
import time

from . import library as lib
from . import rebuild, sources, timing

logger = logging.getLogger(__name__)
_tasks = set()


def enqueue(folder, lid, kind, **options):
    token = lib.uid()
    with lib.database(folder, write=True) as db:
        row = lib.get(db, "lectures", lid)
        lib.idle(db, lid)
        if kind in ("rebuild", "align") and row["cues"] == "[]":
            raise ValueError("请先下载或导入带时间的字幕。")
        if kind not in ("rebuild", "align") and not row["origin"]:
            raise ValueError("本地课次请直接上传文件。")
        files = lib.media_files(folder, db, lid)
        if kind == "align" and options.get("source") not in files:
            raise ValueError("请先下载或导入要对齐的录像。")
        if kind in files:
            raise ValueError("该画面已下载。")
        db.execute(
            "INSERT OR REPLACE INTO jobs VALUES(?,?,?,0,'running','',?)",
            (lid, token, kind, time.time()),
        )
    task = asyncio.create_task(run(folder, lid, token, kind, **options))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return {"token": token}


def decode(path):
    if path.stat().st_size > 2 * 1024**2:
        raise ValueError("字幕超过 2 MiB。")
    data = path.read_bytes()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return rebuild.parse_subtitles(data.decode(encoding))
        except UnicodeError:
            pass
    raise ValueError("无法读取字幕编码，请另存为 UTF-8。")


def materials(db, cid):
    docs = db.execute("SELECT name,units FROM materials WHERE course=?", (cid,)).fetchall()
    cap = 96000 // max(1, len(docs))
    pieces = []
    for doc in docs:
        pages = json.loads(doc["units"])
        if not pages:
            continue
        # Sample throughout the document. Do not privilege the title page.
        step = max(1, len(pages) // max(1, cap // 260))
        body = pages[::step]
        pieces.append(doc["name"] + "\n" + "\n".join(p[: max(1, cap // len(body))] for p in body))
    return "\n".join(pieces)[:100000]


async def run(folder: Path, lid, token, kind, *, use_audio=False, use_frames=False, source=None):
    def update(progress, state="running", error=""):
        with lib.database(folder, write=True) as db:
            db.execute(
                "UPDATE jobs SET state=?,progress=?,error=?,updated=? WHERE lecture=? AND token=?",
                (state, progress, error, time.time(), lid, token),
            )

    async def heartbeat():
        while True:
            await asyncio.sleep(30)
            with lib.database(folder, write=True) as db:
                db.execute(
                    "UPDATE jobs SET updated=? WHERE lecture=? AND token=?",
                    (time.time(), lid, token),
                )

    pulse = asyncio.create_task(heartbeat())
    try:
        with lib.database(folder) as db:
            row = lib.get(db, "lectures", lid)
            course = lib.get(db, "courses", row["course"])
            files = lib.media_files(folder, db, lid)
            clock = timing.read(db, lid)["applied"]
            reference = materials(db, row["course"]) if kind == "rebuild" else ""
        update(2)
        if kind == "align":
            from .alignment import estimate

            result = await estimate(
                files[source], json.loads(row["cues"]), use_audio=use_audio, progress=update
            )
        elif kind == "rebuild":
            video = (
                files.get((clock or {}).get("source")) or files.get("screen") or files.get("camera")
            )
            result = await rebuild.rebuild(
                json.loads(row["cues"]),
                title=course["title"] + " · " + row["title"],
                materials=reference,
                video=video,
                progress=update,
                use_audio=use_audio,
                use_frames=use_frames,
                clock=clock,
            )
        else:
            path, new = await sources.download_info(course["origin"], row["origin"], kind)
            if kind == "subtitles":
                result = {"cues": await asyncio.to_thread(decode, path)}
        with lib.database(folder, write=True) as db:
            if not db.execute(
                "SELECT 1 FROM jobs WHERE lecture=? AND token=?", (lid, token)
            ).fetchone():
                return
            if kind == "align":
                timing.propose(db, row, source, result)
            elif kind in ("rebuild", "subtitles"):
                lib.set_contents(
                    db, lid, revision=row["revision"] if kind == "rebuild" else None, **result
                )
            else:
                # Adopt only newly created, exclusively owned files on the same volume.
                # Existing user downloads are always read-only references.
                target = folder / (lib.uid() + path.suffix.lower())
                managed = False
                if new and path.stat().st_dev == folder.stat().st_dev:
                    try:
                        path.rename(target)
                    except OSError:
                        pass
                    else:
                        managed = True
                try:
                    lib.register(db, folder, lid, kind, target if managed else path, managed)
                except Exception:
                    if managed and not path.exists():
                        target.rename(path)
                    raise
        update(100, "done")
    except asyncio.CancelledError:
        update(0, "failed", "服务停止，任务未完成。请重新尝试。")
        raise
    except Exception as exc:
        logger.warning("Yanhe job %s failed (%s)", kind, type(exc).__name__)
        update(
            0,
            "failed",
            str(exc)[:320]
            if type(exc) is ValueError
            else "处理未完成，请检查模型、存储空间或 AutoSlides 运行状态。",
        )
    finally:
        pulse.cancel()
        with suppress(asyncio.CancelledError):
            await pulse
