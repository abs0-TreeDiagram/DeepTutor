"""HTTP and worker coverage using isolated course libraries and a fake AutoSlides client."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio

from deeptutor.api.routers import yanhe as routes
from deeptutor.yanhe import jobs, sources
from deeptutor.yanhe import library as lib

pytestmark = pytest.mark.asyncio

_COURSE = {"id": "77", "title": "微分方程", "teacher": "测试教师", "term": "2026 秋"}
_SESSION = {"id": "151", "title": "热传导方程", "date": "2026-10-12"}
_TEXT = "1\r\n00:00:14,200 --> 00:00:17,025\r\n能量等式\r\n"


@pytest_asyncio.fixture
async def client(monkeypatch, tmp_path):
    folder = tmp_path / "lecture-library"
    monkeypatch.setattr(lib, "root", lambda: folder)
    monkeypatch.setattr(routes, "get_current_user", lambda: SimpleNamespace(is_admin=True))
    monkeypatch.setattr(
        sources,
        "status",
        AsyncMock(return_value={"available": True, "signed_in": True, "message": ""}),
    )
    monkeypatch.setattr(sources, "courses", AsyncMock(return_value=[_COURSE]))
    monkeypatch.setattr(sources, "sessions", AsyncMock(return_value=[_SESSION]))
    monkeypatch.setattr(
        sources, "download_info", AsyncMock(side_effect=RuntimeError("unexpected download"))
    )
    monkeypatch.setattr(
        "deeptutor.services.llm.complete", AsyncMock(side_effect=RuntimeError("unexpected LLM"))
    )
    app = FastAPI()
    app.include_router(routes.router, prefix="/yanhe")
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as c:
        yield c
    pending = list(jobs._tasks)
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)


async def _remote(client):
    response = await client.post("/yanhe/courses", json={**_COURSE, "origin": _COURSE["id"]})
    assert response.status_code == 200, response.text
    cid = response.json()["id"]
    course = next(c for c in (await client.get("/yanhe")).json() if c["id"] == cid)
    return cid, course["lectures"][0]["id"]


async def _local(client, title="本地课程"):
    cid = (await client.post("/yanhe/courses", json={"title": title})).json()["id"]
    lid = (await client.post(f"/yanhe/courses/{cid}/lectures", json={"title": "第一讲"})).json()[
        "id"
    ]
    return cid, lid


async def _run(client, lid, kind, **options):
    result = await client.post(f"/yanhe/lectures/{lid}/job", json={"kind": kind, **options})
    assert result.status_code == 200, result.text
    assert result.json()["token"]
    await asyncio.gather(*list(jobs._tasks))
    with lib.database(lib.root()) as db:
        return lib.job(db, lid)


async def test_desktop_login_stays_local_even_with_implicit_admin(client):
    headers = {"x-deeptutor-frontend-host": "localhost:3782", "origin": "http://localhost:3782"}
    assert (await client.get("/yanhe/status", headers=headers)).status_code == 200
    for bad in (
        {"origin": "https://external.example"},
        {"origin": "null"},
        {"origin": "http://[invalid"},
        {"x-deeptutor-frontend-host": "192.0.2.1:3782"},
        {"host": "external.example"},
    ):
        assert (await client.get("/yanhe/available", headers=bad)).status_code == 403
    sources.courses.assert_not_awaited()


async def test_admin_gate_applies_before_every_auto_and_library_operation(client, monkeypatch):
    monkeypatch.setattr(routes, "get_current_user", lambda: SimpleNamespace(is_admin=False))
    for url in [
        "/yanhe",
        "/yanhe/status",
        "/yanhe/available",
        "/yanhe/courses/whatever/export",
        "/yanhe/lectures/whatever/video/screen",
    ]:
        assert (await client.get(url)).status_code == 403
    assert (
        await client.post("/yanhe/courses", json={"title": "测试", "origin": "77"})
    ).status_code == 403
    sources.status.assert_not_awaited()
    sources.courses.assert_not_awaited()
    sources.sessions.assert_not_awaited()
    assert not lib.root().exists()


async def test_align_preview_then_save_keeps_absolute_media_records_and_tutor_in_sync(
    client, monkeypatch
):
    from deeptutor.yanhe import alignment, tutor

    cid, lid = await _local(client)
    base = f"/yanhe/lectures/{lid}"
    subtitle = _TEXT.encode()
    assert (await client.post(base + "/job", json={"kind": "align"})).status_code == 400
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("a.srt", subtitle)})
    ).is_success
    assert (
        await client.post(base + "/job", json={"kind": "align", "source": "screen"})
    ).status_code == 400
    for stream in ["screen", "camera"]:
        assert (
            await client.post(
                base + "/upload/" + stream, files={"file": ("v.mp4", stream.encode())}
            )
        ).is_success
    await client.post(base + "/progress", json={"seconds": 24, "duration": 600})
    await client.post(base + "/bookmarks", json={"start": 15, "note": "能量笔记"})
    with lib.database(lib.root(), write=True) as db:
        row = lib.detail(db, lid)
        lib.set_contents(
            db,
            lid,
            [{**row["cues"][0], "corrected": "能量恒等式"}],
            [{"start": 14.2, "title": "能量法", "children": [{"title": "证明", "start": 14.2}]}],
            revision=row["revision"],
        )
        db.execute(
            "INSERT INTO turns(lecture,position,question,answer,refs,created) VALUES(?,?,?,?,?,?)",
            (lid, 15, "何时？", "此前。", '[{"start":15}]', 1),
        )

    async def estimate(video, cues, *, use_audio, progress):
        assert video.read_bytes() == b"camera"
        assert cues[0]["start"] == 14.2
        assert not use_audio
        progress(65)
        return {"offset": 2.5, "scale": 1.01, "summary": "测试结果", "method": "local"}

    monkeypatch.setattr(alignment, "estimate", estimate)
    before = (await client.get(base)).json()
    assert (await _run(client, lid, "align", source="camera"))["state"] == "done"
    pending = (await client.get(base)).json()
    assert pending["timing"]["proposal"]["source"] == "camera"
    assert pending["timing"]["applied"] is None
    assert before["cues"] == pending["cues"]
    assert (
        await client.post(
            base + "/timing", json={"action": "accept", "revision": before["revision"]}
        )
    ).status_code == 400
    accept = {"action": "accept", "revision": pending["revision"], "delta": -0.5}
    assert (await client.post(base + "/timing", json=accept)).is_success
    assert (await client.post(base + "/timing", json=accept)).status_code == 400
    after = (await client.get(base)).json()
    for key in ("bookmarks", "turns", "position", "duration"):
        assert after[key] == before[key]
    assert after["timing"]["proposal"] is None
    assert after["cues"][0]["start"] == 16.342
    assert after["cues"][0]["end"] == 19.195
    assert after["cues"][0]["sourceStart"] == 14.2
    assert after["cues"][0]["corrected"] == "能量恒等式"
    assert after["chapters"][0]["children"][0]["start"] == 16.342
    hits = (await client.get(f"/yanhe/courses/{cid}/search", params={"q": "能量"})).json()
    assert {r["kind"]: r["start"] for r in hits} == {"书签": 15, "字幕": 16.342, "大纲": 16.342}
    turn, ctx = tutor._snapshot(lib.root(), lid, 17, False)
    assert ctx["cues"][0]["start"] == ctx["outline"][0]["start"] == 16.342
    assert turn.lookup({"tool": "transcript", "start": 17})["cues"][0]["start"] == 16.342
    assert not tutor._snapshot(lib.root(), lid, 15, False)[1]["cues"]
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("again.srt", subtitle)})
    ).is_success
    assert (await client.get(base)).json() == after
    assert (await _run(client, lid, "align", source="camera"))["state"] == "done"
    assert (await client.delete(base + "/video/camera")).is_success
    detached = (await client.get(base)).json()
    assert detached["timing"]["proposal"] is None
    assert detached["cues"] == after["cues"]
    assert (
        await client.post(
            base + "/timing", json={"action": "restore", "revision": detached["revision"]}
        )
    ).is_success
    restored = (await client.get(base)).json()
    assert restored["cues"] == before["cues"]
    assert restored["chapters"] == before["chapters"]


async def test_manual_timing_survives_rebuild_and_resets_only_for_new_captions(client, monkeypatch):
    _, lid = await _local(client)
    base = f"/yanhe/lectures/{lid}"

    async def upload(text):
        assert (
            await client.post(base + "/upload/subtitles", files={"file": ("s.srt", text.encode())})
        ).is_success

    await upload(_TEXT)

    async def edit(action, delta=0):
        revision = (await client.get(base)).json()["revision"]
        return await client.post(
            base + "/timing", json={"action": action, "revision": revision, "delta": delta}
        )

    assert (await edit("accept")).status_code == 400
    assert (await edit("adjust", -20)).status_code == 400
    assert (await edit("adjust", -2.1)).is_success
    assert (await edit("adjust", 0.6)).is_success

    async def rebuild(cues, **opts):
        assert opts["clock"]["offset"] == -1.5
        assert cues[0]["start"] == 14.2
        return dict(cues=cues, chapters=[{"title": "重建后的主题", "start": 14.2}])

    monkeypatch.setattr(jobs.rebuild, "rebuild", rebuild)
    assert (await _run(client, lid, "rebuild"))["state"] == "done"
    rebuilt = (await client.get(base)).json()
    assert rebuilt["cues"][0]["start"] == rebuilt["chapters"][0]["start"] == 12.7
    await upload(_TEXT.replace("等式", "恒等式"))
    fresh = (await client.get(base)).json()
    assert fresh["cues"][0]["start"] == 14.2
    assert fresh["timing"] == {"applied": None, "proposal": None}


async def test_inconclusive_analysis_preserves_saved_timing_and_can_retry(client, monkeypatch):
    from deeptutor.yanhe import alignment

    _, lid = await _local(client)
    base = f"/yanhe/lectures/{lid}"
    await client.post(base + "/upload/subtitles", files={"file": ("s.srt", _TEXT.encode())})
    await client.post(base + "/upload/screen", files={"file": ("s.mp4", b"empty")})
    row = (await client.get(base)).json()
    await client.post(
        base + "/timing", json={"action": "adjust", "revision": row["revision"], "delta": -0.5}
    )
    initial = (await client.get(base)).json()
    estimate = AsyncMock(side_effect=ValueError("证据不足。"))
    monkeypatch.setattr(alignment, "estimate", estimate)
    failed = await _run(client, lid, "align", source="screen", use_audio=True)
    assert failed["state"] == "failed" and failed["error"] == "证据不足。"
    assert estimate.await_args.kwargs["use_audio"] is True
    assert (await client.get(base)).json() == initial
    estimate.side_effect = None
    estimate.return_value = dict(offset=2.5, scale=1, summary="建议", method="local")
    assert (await _run(client, lid, "align", source="screen"))["state"] == "done"
    pending = (await client.get(base)).json()
    assert (
        await client.post(
            base + "/timing", json={"action": "discard", "revision": pending["revision"]}
        )
    ).is_success
    assert (await client.get(base)).json()["timing"] == initial["timing"]


async def test_sync_keeps_existing_id_progress_and_bookmarks(client):
    assert (await client.get("/yanhe/status")).json()["signed_in"]
    assert (await client.get("/yanhe/available")).json() == [_COURSE]
    cid, lid = await _remote(client)
    assert (cid, lid) == await _remote(client)
    base = f"/yanhe/lectures/{lid}"
    assert (
        await client.post(base + "/progress", json={"seconds": 44.5, "duration": 1500})
    ).is_success
    assert (
        await client.post(base + "/bookmarks", json={"start": 31, "end": 44, "note": "重点"})
    ).is_success
    sources.sessions.return_value = [
        {**_SESSION, "title": "第一讲（更新）"},
        {"id": "152", "title": "第二讲", "date": "2026-10-13"},
    ]
    sync = f"/yanhe/courses/{cid}/sync"
    for _ in range(2):
        assert (await client.post(sync)).json()["count"] == 2
    courses = (await client.get("/yanhe")).json()
    assert len(courses) == 1 and len(courses[0]["lectures"]) == 2
    row = (await client.get(base)).json()
    assert row["title"] == "第一讲（更新）" and row["position"] == 44.5 and row["duration"] == 1500
    assert row["bookmarks"][0]["note"] == "重点"
    sources.sessions.side_effect = ValueError("登录已失效")
    assert (await client.post(sync)).status_code == 400
    assert (await client.get("/yanhe")).json() == courses


async def test_redownload_only_video_preserves_reconstruction_references_and_other_stream(
    client, tmp_path, monkeypatch
):
    cid, lid = await _remote(client)
    base = f"/yanhe/lectures/{lid}"
    stream = base + "/video/screen"
    supplied = tmp_path / "export.srt"
    supplied.write_bytes(_TEXT.encode("gb18030"))
    external = tmp_path / "screen.mp4"

    async def download(origin, session, kind):
        assert (origin, session) == (_COURSE["id"], _SESSION["id"])
        if kind == "subtitles":
            return supplied, False
        assert kind == "screen"
        external.write_bytes(b"recorded-video")
        return external, True

    sources.download_info.side_effect = download
    assert (await _run(client, lid, "subtitles"))["state"] == "done"
    assert (await _run(client, lid, "screen"))["state"] == "done"
    assert not external.exists()
    assert (await client.post(base + "/job", json={"kind": "screen"})).status_code == 400
    camera = await client.post(base + "/upload/camera", files={"file": ("camera.mp4", b"teacher")})
    assert camera.is_success, camera.text
    r = await client.get(stream, headers={"Range": "bytes=0-3"})
    assert (r.status_code, r.content) == (206, b"reco")
    assert "no-store" in r.headers["cache-control"]
    material = await client.post(
        f"/yanhe/courses/{cid}/materials", files={"file": ("资料.md", "证明能量等式。".encode())}
    )
    assert material.json()["pages"] >= 1, material.text

    async def reconstruct(cues, **options):
        assert cues == [{"start": 14.2, "end": 17.025, "text": "能量等式"}]
        assert options["video"].read_bytes() == b"recorded-video"
        assert "证明能量等式" in options["materials"]
        assert options["use_frames"] and not options["use_audio"]
        options["progress"](60)
        return {
            "cues": [{**cues[0], "corrected": "能量恒等式", "board": "E(t)"}],
            "chapters": [{"title": "能量法", "start": 14.2, "summary": "证明", "children": []}],
            "warnings": ["测试警告"],
        }

    monkeypatch.setattr(jobs.rebuild, "rebuild", reconstruct)
    assert (await _run(client, lid, "rebuild", use_frames=True))["state"] == "done"
    monkeypatch.setattr(
        "deeptutor.services.llm.complete", AsyncMock(return_value="由分部积分得到。【#1】")
    )
    assert (
        await client.post(base + "/ask", json={"seconds": 15.7, "question": "这里为什么成立？"})
    ).is_success
    assert (await client.post(base + "/progress", json={"seconds": 17, "duration": 40})).is_success
    assert (await client.post(base + "/bookmarks", json={"start": 14.2, "note": "复习"})).is_success
    before = (await client.get(base)).json()
    assert before["turns"] and before["chapters"] and before["bookmarks"]
    # Syncing or manually importing the identical source again must not
    # discard the expensive, separately stored reconstruction.
    assert (await _run(client, lid, "subtitles"))["state"] == "done"
    assert (await client.get(base)).json() == before
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("same.srt", _TEXT.encode())})
    ).is_success
    assert (await client.get(base)).json() == before
    for _ in range(2):
        assert (await client.delete(stream)).is_success
        assert (await client.get(stream)).status_code == 404
        assert (await client.get(base + "/video/camera")).content == b"teacher"
        assert (await client.get(base)).json() == before
        assert (await _run(client, lid, "screen"))["state"] == "done"
        assert (await client.get(stream)).content == b"recorded-video"
        assert (await client.get(base)).json() == before
    assert supplied.is_file()
    result = (await client.get(f"/yanhe/courses/{cid}/export")).json()
    assert result["lectures"] == [before]
    assert "recorded-video" not in str(result)
    assert str(tmp_path) not in str(result)
    assert (await client.get("/yanhe")).json()[0]["materials"]


async def test_existing_external_video_is_only_detached(client, tmp_path):
    _, lid = await _remote(client)
    path = tmp_path / "existing.mp4"
    path.write_bytes(b"already-here")
    sources.download_info.side_effect = None
    sources.download_info.return_value = (path, False)
    for _ in range(2):
        assert (await _run(client, lid, "camera"))["state"] == "done"
        assert not (await client.get("/yanhe")).json()[0]["lectures"][0]["media"]["camera"][
            "managed"
        ]
        assert (await client.delete(f"/yanhe/lectures/{lid}/video/camera")).is_success
        assert path.read_bytes() == b"already-here"


async def test_local_course_import_search_bookmark_scope_and_invalid_files(client):
    cid, lid = await _local(client)
    other, other_lid = await _local(client, "隔离课程")
    base = f"/yanhe/lectures/{lid}"
    assert (await client.post(f"/yanhe/courses/{cid}/sync")).status_code == 400
    for kind in ["screen", "subtitles", "rebuild"]:
        assert (await client.post(base + "/job", json={"kind": kind})).status_code == 400
    for kind, name, data in [
        ("screen", "wrong.cs", b"invalid"),
        ("screen", "empty.mp4", b""),
        ("subtitles", "wrong.srt", b"not a caption"),
        ("subtitles", "huge.vtt", b"0" * (2**21 + 1)),
    ]:
        assert (
            await client.post(base + "/upload/" + kind, files={"file": (name, data)})
        ).status_code == 400
    assert not list(lib.root().glob("*.mp4")) and not list(lib.root().glob("*.srt"))
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("valid.srt", _TEXT.encode())})
    ).is_success
    assert (await client.post(base + "/bookmarks", json={"start": 8, "end": 6})).status_code == 400
    assert (
        await client.post(base + "/bookmarks", json={"start": 8, "note": "能量问题"})
    ).is_success
    mark = (await client.get(base)).json()["bookmarks"][0]["id"]
    assert (
        await client.post(f"/yanhe/lectures/{other_lid}/bookmarks", json={"id": mark, "start": 5})
    ).status_code == 400
    await client.delete(f"/yanhe/lectures/{other_lid}/bookmarks/{mark}")
    assert (
        await client.post(
            base + "/bookmarks", json={"id": mark, "start": 12, "tag": "疑问", "note": "能量问题"}
        )
    ).is_success
    assert (await client.get(base)).json()["bookmarks"][0]["start"] == 12
    target = f"/yanhe/courses/{cid}/materials"
    contents = "能量恒等式。".encode()
    assert (await client.post(target, files={"file": ("../example.txt", contents)})).is_success
    assert (await client.get(f"/yanhe/courses/{other}/search", params={"q": "能量"})).json() == []
    found = (await client.get(f"/yanhe/courses/{cid}/search", params={"q": "能量"})).json()
    assert len(found) == 3
    course = next(c for c in (await client.get("/yanhe")).json() if c["id"] == cid)
    doc = course["materials"][0]
    assert doc["name"] == "example.txt" and doc["pages"]
    path = f"/yanhe/materials/{doc['id']}"
    assert found[-1]["material"] == doc["id"] and found[-1]["page"] == 1
    assert "能量恒等式" in (await client.get(path + "/pages/1")).json()["text"]
    assert (await client.get(path + "/pages/0")).status_code == 404
    assert (await client.get(path + "/pages/9")).status_code == 404
    assert (await client.get(path)).content == contents
    assert (await client.delete(path)).is_success
    assert (await client.get(path + "/pages/1")).status_code == 404
    assert (await client.get(path)).status_code >= 400
    assert (await client.delete(base + "/bookmarks/" + mark)).is_success
    assert not (await client.get(base)).json()["bookmarks"]


async def test_running_job_guard_failure_and_recovery(client, monkeypatch):
    _, lid = await _local(client)
    base = f"/yanhe/lectures/{lid}"
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("a.srt", _TEXT.encode())})
    ).is_success
    before = (await client.get(base)).json()
    started, release = asyncio.Event(), asyncio.Event()

    async def fail(*args, **kwargs):
        started.set()
        await release.wait()
        raise RuntimeError("private details")

    monkeypatch.setattr(jobs.rebuild, "rebuild", fail)
    assert (await client.post(base + "/job", json={"kind": "rebuild"})).is_success
    await asyncio.wait_for(started.wait(), 2)
    active = list(jobs._tasks)
    assert (await client.post(base + "/job", json={"kind": "rebuild"})).status_code == 400
    assert (await client.delete(base + "/video/screen")).status_code == 400
    assert (
        await client.post(base + "/upload/subtitles", files={"file": ("b.srt", _TEXT.encode())})
    ).status_code == 400
    release.set()
    await asyncio.gather(*active)
    status = (await client.get("/yanhe")).json()[0]["lectures"][0]["job"]
    assert status["state"] == "failed" and "private details" not in status["error"]
    assert (await client.get(base)).json() == before
    monkeypatch.setattr(
        jobs.rebuild,
        "rebuild",
        AsyncMock(
            return_value={"cues": before["cues"], "chapters": [{"title": "重试", "start": 14.2}]}
        ),
    )
    assert (await _run(client, lid, "rebuild"))["state"] == "done"
    assert (await client.get(base)).json()["chapters"][0]["title"] == "重试"


async def test_failure_before_answer_does_not_save_the_turn_or_leak_provider_details(client):
    _, lid = await _local(client)
    base = f"/yanhe/lectures/{lid}"
    assert (
        await client.post(base + "/ask", json={"seconds": 1, "question": "   "})
    ).status_code == 400
    result = await client.post(base + "/ask", json={"seconds": 1, "question": "这里讲了什么？"})
    assert result.status_code == 502 and "unexpected LLM" not in result.text
    assert not (await client.get(base)).json()["turns"]
