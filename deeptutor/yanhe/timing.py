"""Keep imported subtitle times immutable. Only the playback view uses the fitted clock."""

from __future__ import annotations

import json
import math


def read(db, lid: str) -> dict:
    row = db.execute(
        "SELECT applied,proposal FROM caption_timing WHERE lecture=?", (lid,)
    ).fetchone()
    return {
        "applied": json.loads(row[0]) if row and row[0] else None,
        "proposal": json.loads(row[1]) if row and row[1] else None,
    }


def seconds(stamp: float, clock: dict | None) -> float:
    if not clock:
        return stamp
    return max(0.0, round(stamp * clock["scale"] + clock["offset"], 3))


def project(cues: list, chapters: list, clock: dict | None, *, include_source=False):
    """Translate freshly decoded cues and their chapter anchors, never media bookmarks."""
    if not clock:
        return
    for cue in cues:
        if include_source:
            cue.update(sourceStart=cue["start"], sourceEnd=cue["end"])
        cue.update(start=seconds(cue["start"], clock), end=seconds(cue["end"], clock))
    for chapter in chapters:
        for item in (chapter, *chapter.get("children", [])):
            if include_source:
                item["sourceStart"] = item["start"]
            item["start"] = seconds(item["start"], clock)


def _check(row, clock):
    offset, scale = clock["offset"], clock["scale"]
    if (
        not math.isfinite(offset)
        or abs(offset) > 86400
        or not math.isfinite(scale)
        or not 0.8 <= scale <= 1.2
    ):
        raise ValueError("偏移量或时长变化过大，请核对字幕和录像是否属于同一节课。")
    cues = json.loads(row["cues"])
    if not cues or not any(
        seconds(c["end"], clock) > 0
        and (not row["duration"] or seconds(c["start"], clock) < row["duration"])
        for c in cues
    ):
        raise ValueError("调整后没有字幕落在录像内，请检查偏移方向和秒数。")


def _write(db, row, applied, proposal):
    updated = db.execute(
        "UPDATE lectures SET revision=revision+1 WHERE id=? AND revision=?",
        (row["id"], row["revision"]),
    )
    if not updated.rowcount:
        raise ValueError("本节字幕已变更，请刷新后重试。")
    db.execute(
        "INSERT OR REPLACE INTO caption_timing(lecture,applied,proposal) VALUES(?,?,?)",
        (
            row["id"],
            json.dumps(applied, ensure_ascii=False, allow_nan=False) if applied else None,
            json.dumps(proposal, ensure_ascii=False, allow_nan=False) if proposal else None,
        ),
    )


def propose(db, row, source, result):
    clock = {
        "source": source,
        "offset": round(float(result["offset"]), 3),
        "scale": float(result["scale"]),
        "method": str(result["method"])[:80],
        "summary": str(result["summary"])[:500],
    }
    _check(row, clock)
    _write(db, row, read(db, row["id"])["applied"], clock)


def change(db, row, *, revision: int, action: str, delta: float = 0):
    if revision != row["revision"]:
        raise ValueError("本节字幕已变更，请刷新后重试。")
    lid = row["id"]
    state = read(db, lid)
    if action == "restore":
        applied = None
    elif action == "discard":
        applied = state["applied"]
    else:
        base = state["proposal" if action == "accept" else "applied"]
        if action == "accept" and not base:
            raise ValueError("没有待应用的对齐建议，请重新分析。")
        applied = dict(base or {"scale": 1.0, "offset": 0.0})
        if delta or not base:
            applied.update(
                offset=round(applied["offset"] + delta, 3),
                method="manual",
                summary="已手动调整字幕时间。",
            )
        _check(row, applied)
        if applied["offset"] == 0 and applied["scale"] == 1:
            applied = None
    _write(db, row, applied, None)
    db.execute("DELETE FROM jobs WHERE lecture=? AND kind='align'", (lid,))
