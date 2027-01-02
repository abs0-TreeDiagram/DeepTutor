"""A locally hidden holiday remains accessible after syncing a course."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import pytest

from deeptutor.api.routers import yanhe as routes
from deeptutor.yanhe import library as lib


@pytest.mark.asyncio
async def test_no_class_survives_sync_and_restore(tmp_path, monkeypatch):
    folder = tmp_path / "course"
    monkeypatch.setattr(lib, "root", lambda: folder)
    monkeypatch.setattr(routes, "get_current_user", lambda: SimpleNamespace(is_admin=True))
    remote = [
        {"id": "12", "title": "假期调休", "date": "2026-10-01"},
        {"id": "13", "title": "正常上课", "date": "2026-10-08"},
    ]
    monkeypatch.setattr(routes.sources, "sessions", AsyncMock(return_value=remote))
    with lib.database(folder, write=True) as db:
        cid = lib.course(db, "测试课程", "9")
        lid = lib.lecture(db, cid, "第一讲", "12", "2026-10-01")
        lib.set_contents(db, lid, [{"text": "保留的字幕", "start": 0, "end": 30}])
        video = folder / f"{lib.uid()}.mp4"
        video.write_bytes(b"lecture")
        lib.register(db, folder, lid, "screen", video, True)
        db.execute(
            "INSERT INTO turns(lecture,position,question,answer,refs,created) "
            "VALUES(?,5,'问题','回答','[]',1)",
            (lid,),
        )
        db.execute("DROP TABLE no_class")  # Simulate a library created before this feature.
    app = FastAPI()
    app.include_router(routes.router, prefix="/yanhe")
    path = f"/yanhe/lectures/{lid}"
    mark = path + "/no-class"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://localhost") as c:
        assert (await c.post(path + "/progress", json={"seconds": 8})).is_success
        assert (await c.post(path + "/bookmarks", json={"start": 4, "note": "笔记"})).is_success
        before = (await c.get(path)).json()
        assert before["no_class"] is False
        for _ in range(2):
            assert (await c.post(mark, json={"no_class": True})).is_success
        assert (await c.post(f"/yanhe/courses/{cid}/sync")).is_success
        course = (await c.get("/yanhe")).json()[0]
        assert [row["no_class"] for row in course["lectures"]] == [True, False]
        assert course["lectures"][0]["media"]["screen"]["managed"]
        assert course["bookmarks"][0]["note"] == "笔记"
        assert (await c.get(path)).json() == {**before, "title": "假期调休", "no_class": True}
        for _ in range(2):
            assert (await c.post(mark, json={"no_class": False})).is_success
        assert (await c.get(path)).json() == {**before, "title": "假期调休"}
        assert video.read_bytes() == b"lecture"
        assert (await c.post(mark, json={"no_class": "yes"})).status_code == 422
        unknown = f"/yanhe/lectures/{lib.uid()}/no-class"
        assert (await c.post(unknown, json={"no_class": True})).status_code == 400
        status = path + "/status"
        assert (await c.post(status, json={"status": "invalid"})).status_code == 422
        for value in ("no_class", "studied", "no_class", "studied", "unmarked"):
            expected = {"studied": value == "studied", "no_class": value == "no_class"}
            assert (await c.post(status, json={"status": value})).json() == expected
            assert (await c.post(f"/yanhe/courses/{cid}/sync")).is_success
            assert (await c.get(path)).json() == {**before, "title": "假期调休", **expected}
            row = (await c.get("/yanhe")).json()[0]["lectures"][0]
            assert {key: row[key] for key in expected} == expected
        await c.post(status, json={"status": "studied"})
        await c.post(mark, json={"no_class": True})
        assert (await c.get(path)).json()["studied"] is False
