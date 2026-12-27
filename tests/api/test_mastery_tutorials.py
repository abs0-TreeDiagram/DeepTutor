"""Exercise proposals, checkpoint recovery, PDF review and publication without a live account."""

import asyncio
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from deeptutor.api.routers import knowledge
from deeptutor.api.routers import mastery_tutorials as projects
from deeptutor.api.utils.task_id_manager import TaskIDManager
from deeptutor.knowledge.staging import content_hash
from deeptutor.learning import tutorial_writer as writer
from deeptutor.multi_user import knowledge_access
from deeptutor.utils import document_extractor


@pytest.fixture()
def course(tmp_path, monkeypatch):
    root = tmp_path / "projects"
    monkeypatch.setattr(projects, "_root", lambda: root)
    raw = tmp_path / "math" / "raw"
    raw.mkdir(parents=True)
    (raw / "notes.md").write_text("Selected text")
    (raw / "private.md").write_text("Unrelated chapter")
    monkeypatch.setattr(projects, "_target", lambda kb: tmp_path / "math")
    monkeypatch.setattr(
        knowledge_access,
        "resolve_kb_document_path",
        lambda kb, path: raw / path if path in {"notes.md", "private.md"} else None,
    )
    return projects.TutorialRequest(
        goal="学习向量",
        sources=[projects.Material(kb="math", path="notes.md")],
        target="math",
        feedback="只学实数域",
    )


async def complete():
    await asyncio.gather(*projects._tasks)
    return (await projects.list_tutorials())["projects"][0]


async def advance(row, action, feedback=""):
    await projects.tutorial_action(
        row["id"],
        projects.TutorialAction(
            action=action,
            feedback=feedback,
            revision=row["revision"],
        ),
    )
    return await complete()


@pytest.mark.asyncio
async def test_workflow_recovers_and_reuses_pdf_without_original_sources(
    course, monkeypatch, tmp_path
):
    policy = {"mode": "custom", "instructions": "安排正交投影的证明，也可补充其他项目。"}
    course.project_policy = projects.ProjectPolicy(**policy)
    project = {
        "chapter": "2",
        "title": "正交投影",
        "question": "如何证明投影使距离最小？",
        "reviewable": True,
    }
    calls = []
    errors = ["chapter", "revision"]

    async def generate(work, instruction, context):
        calls.append(instruction)
        assert context["project_policy"] == policy
        assert (work / "source-0001.md").read_text() == "Selected text"
        assert not (work / "source-0002.md").exists()
        if instruction == writer.PLAN:
            writer.write_json(
                work / "proposal.json",
                {
                    "title": "内积空间",
                    "scope": context["instructions"],
                    "chapters": ["一", "二"],
                    "projects": [project],
                    "questions": [],
                },
            )
        elif "current_chapter" in context:
            i = 1 if context["current_chapter"] == "一" else 2
            if i == 2 and errors[0] == "chapter":
                errors.pop(0)
                raise ValueError("中断")
            writer.write_file(
                work / f"chapter-{i:02}.tex",
                r"\chapter{Title}"
                + (r"\studyproject{1}正交投影" if i == 2 else "")
                + r"\minimum{1}q\solution{1}a",
            )
        elif context.get("revision") and errors:
            errors.pop()
            raise ValueError("编译失败")
        else:
            writer.write_file(work / "delivery.pdf", "PDF " + context["revision"])
        return "已核对"

    async def extract(*args, **kwargs):
        return "可检索的正文" * 20

    monkeypatch.setattr(writer, "consult", generate)
    monkeypatch.setattr(document_extractor, "extract_text_from_path_isolated", extract)
    await projects.new_tutorial(course)
    first = await complete()
    assert first["status"] == "plan"
    assert "只学实数域" in first["proposal"]["scope"]
    second = await advance(first, "plan", "加入证明")
    assert "加入证明" in second["proposal"]["scope"]
    with pytest.raises(HTTPException, match="刷新"):
        await advance(first, "write")
    failed = await advance(second, "write")
    assert failed["status"] == "failed" and failed["completed"] == 1
    draft = await advance(failed, "retry")
    assert draft["status"] == "review" and draft["preview"]
    assert sum("仅编写第 1 章" in item for item in calls) == 1
    pdf = Path((await projects.preview_tutorial(draft["id"])).path)
    broken = await advance(draft, "revise", "改版")
    assert broken["status"] == "failed" and pdf.read_text() == "PDF "
    revised = await advance(broken, "retry")
    assert pdf.read_text(encoding="utf-8") == "PDF 改版"
    uploaded = []

    async def upload(kb, tasks, *, files, **kwargs):
        assert kb == "math" and len(files) == 1
        task_manager = TaskIDManager.get_instance()
        task_id = task_manager.generate_task_id("test-index", str(tmp_path))
        name = files[0].filename
        uploaded.append(name)
        target = tmp_path / "math" / "raw" / name
        target.write_bytes(files[0].file.read())

        async def index():
            if len(uploaded) > 1:
                writer.write_json(
                    target.parent.parent / "metadata.json",
                    {
                        "file_hashes": {name: content_hash(target)},
                    },
                )
            task_manager.update_task_status(task_id, "completed")

        tasks.add_task(index)
        return {"task_id": task_id}

    monkeypatch.setattr(knowledge, "upload_files", upload)
    unindexed = await advance(revised, "publish")
    assert unindexed["status"] == "failed" and "source" not in unindexed
    ready = await advance(unindexed, "retry")
    assert ready["status"] == "ready"
    assert ready["source"]["metadata"]["path"] == uploaded[-1]
    assert ready["source"]["kind"] == "file"
    assert ready["source"]["metadata"]["kb_name"] == "math"
    assert ready["source"] == await projects._publish(pdf.parent, ready)
    assert len(uploaded) == 2
    reused = await advance(ready, "use")
    assert reused["project_policy"] == policy
    assert reused["proposal"]["projects"] == [project]
    (tmp_path / "math" / "raw" / uploaded[-1]).write_bytes(b"changed")
    with pytest.raises(HTTPException, match="修改"):
        await advance(ready, "use")
    await projects.remove_tutorial(ready["id"])
    assert not pdf.exists()
    assert (tmp_path / "math" / "raw" / uploaded[-1]).exists()


@pytest.mark.asyncio
async def test_pause_and_resume_after_restart(course, monkeypatch):
    started = asyncio.Event()

    async def generate(work, context):
        started.set()
        await asyncio.sleep(30)

    monkeypatch.setattr(writer, "propose", generate)
    row = await projects.new_tutorial(course)
    await asyncio.wait_for(started.wait(), timeout=5)
    with pytest.raises(HTTPException):
        await projects.remove_tutorial(row["id"])
    paused = await advance(row, "pause")
    assert paused["status"] == "paused"
    folder = projects._directory(row["id"])
    (folder / "heartbeat").unlink(missing_ok=True)
    writer.write_json(folder / "state.json", {**row, "updated": 0})
    assert projects._load(folder)["status"] == "failed"
    monkeypatch.setattr(projects, "_root", lambda: folder / "other")
    with pytest.raises(HTTPException):
        await projects.preview_tutorial(row["id"])


def test_no_silent_fallback_on_missing_selection(course, tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="无法读取"):
        writer.prepare_sources(tmp_path, [{"kb": "math", "path": "../missing.md"}])
    monkeypatch.setattr(
        knowledge_access,
        "resolve_kb_manifest",
        lambda *a, **k: SimpleNamespace(enumerable=True, omitted=1, documents=[1]),
    )
    with pytest.raises(ValueError, match="完整列出"):
        writer.prepare_sources(tmp_path, [{"kb": "math", "path": ""}])
    with pytest.raises(HTTPException):
        projects._directory("../outside")


def test_compulsory_solutions_only_for_minimum(tmp_path):
    file = tmp_path / "chapter-01.tex"
    for bad in (
        r"\chapter{A}\minimum{1}x",
        r"\chapter{A}\standard{1}x\solution{1}y",
        r"\chapter{A}\minimum{1}x%\solution{1}y",
    ):
        writer.write_file(file, bad)
        with pytest.raises(ValueError):
            writer.check_chapter(tmp_path, 1)
    writer.write_file(file, r"\chapter{A}\minimum{1}x\standard{2}y\extension{3}z\solution{1}a")
    writer.check_chapter(tmp_path, 1)
    with pytest.raises(ValueError, match="项目"):
        writer.check_chapter(tmp_path, 1, [{"chapter": "1"}])


@pytest.mark.asyncio
async def test_project_policy_enforced_in_tutorial(course, monkeypatch):
    course.project_policy = projects.ProjectPolicy(mode="custom", instructions="  ")
    with pytest.raises(HTTPException, match="自定义项目"):
        await projects.new_tutorial(course)

    async def generate(work, instruction, context):
        writer.write_json(
            work / "proposal.json",
            {
                "title": "向量",
                "scope": "内积",
                "chapters": ["投影"],
                "projects": [
                    {"chapter": "2", "title": "距离", "question": "如何求距离？", "reviewable": False}
                ],
            },
        )
        return "已核对"

    monkeypatch.setattr(writer, "consult", generate)
    course.project_policy = projects.ProjectPolicy(mode="none")
    await projects.new_tutorial(course)
    assert "不安排项目" in (await complete())["message"]
    course.project_policy = projects.ProjectPolicy(mode="auto")
    await projects.new_tutorial(course)
    assert "章号" in (await complete())["message"]


@pytest.mark.asyncio
async def test_no_remote_site_may_drive_cli(monkeypatch):
    from deeptutor.services import auth

    monkeypatch.setattr(auth, "AUTH_ENABLED", False)
    request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={})
    request.headers["origin"] = "https://other.invalid"
    with pytest.raises(HTTPException):
        await projects._local_origin(request)
    request.headers["origin"] = "http://localhost:3000"
    await projects._local_origin(request)
    request.headers.clear()
    request.client.host = "192.0.2.1"
    with pytest.raises(HTTPException):
        await projects._local_origin(request)
