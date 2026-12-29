"""Project files, consultation, submission and review selection have separate effects."""

import json

import pytest

from deeptutor.capabilities.mastery import tools
from deeptutor.learning import project_workspace as projects
from deeptutor.learning.models import KnowledgePoint, LearningModule, PendingQuestion, TopicMetadata
from deeptutor.learning.service import LearningService
from deeptutor.learning.storage import ArchivedTopicError, LearningStore


@pytest.fixture
def store(tmp_path):
    store = LearningStore(tmp_path)
    for path in ("p", "other"):
        points = [
            KnowledgePoint(
                id=key,
                module_id="m",
                name=f"Point {key}",
                type="procedure",
                project=None if key == "main" else {"review": key == "project"},
            )
            for key in ("main", "project", "optional")
        ]
        LearningService(store).create_topic(
            path,
            name=path,
            modules=[LearningModule(id="m", name="Topic", order=0, knowledge_points=points)],
            metadata=TopicMetadata(path_id=path),
            sources=[],
        )
    return store


def change(store, action, *, key="project", files=None, reply=None, **params):
    state = projects.workspace(store, "p", key)
    return projects.change(
        store,
        "p",
        key,
        {"action": action, "revision": state["revision"], **params},
        files=files,
        reply=reply,
    )


def upload(store, key="project", contents=b"return value"):
    state = change(store, "upload", key=key, files=[("code.py", contents), ("draft", b"\0\1")])
    return state["versions"][0]["id"]


def grade(store, version_id, *, key="project", quote="return value"):
    return change(
        store,
        "grade",
        key=key,
        version_id=version_id,
        reply={
            "score": 0,
            "content": "Incomplete.",
            "summary": "The return value is known.",
            "anchors": [{"quote": quote, "location": "code.py L1"}] if quote else [],
        },
    )


def test_companion_is_local_to_the_project_without_recording_a_turn(store):
    state = change(store, "companion", companion="@dito")
    assert state["companion"] == "@dito"
    assert not state["messages"] and not state["mastered"]
    assert not projects.workspace(store, "p", "optional").get("companion")
    with pytest.raises(ValueError):
        change(store, "companion", companion="invalid")
    assert change(store, "companion", companion="")["companion"] == ""


def test_storage_and_selection_are_scoped_to_both_path_and_point(store):
    version = upload(store)
    workspace = projects.workspace(store, "p", "project")
    assert not workspace["messages"] and workspace["versions"][0]["score"] is None
    assert not projects.project_context(store, "p", "project", transcript=True)
    assert projects.download(store, "p", "project", version, 1) == ("draft", b"\0\1")
    for path, key in [("p", "optional"), ("other", "project")]:
        assert not projects.workspace(store, path, key)["versions"]
        with pytest.raises(KeyError):
            projects.download(store, path, key, version, 0)
        with pytest.raises(KeyError):
            projects.change(
                store, path, key, {"revision": 0, "action": "master", "version_id": version}
            )
    with pytest.raises(KeyError):
        projects.workspace(store, "p", "main")
    with pytest.raises(projects.StaleProject):
        change(store, "delete", revision=0, version_id=version)
    assert projects.download(store, "p", "project", version, 0)[1] == b"return value"
    change(store, "delete", version_id=version)
    with pytest.raises(KeyError):
        projects.download(store, "p", "project", version, 0)


def test_discussion_is_not_an_evaluation_and_thread_is_independent(store):
    LearningService(store).register_question(
        "p", PendingQuestion(question_id="open", knowledge_point_id="main")
    )
    before = store.load("p")
    version = upload(store)
    for turn in range(5):
        result = change(
            store,
            "chat",
            message=f"Question {turn}",
            version_id=version,
            reply={"content": f"Answer {turn}", "summary": f"Conclusion {turn}", "score": 85},
        )
        assert result["versions"][0]["score"] is None
    assert not result["mastered"]
    assert projects.project_context(store, "p", "project") == "Conclusion 4"
    recent = projects.project_context(store, "p", "project", transcript=True)
    assert "Question 0" not in recent and "Answer 4" in recent
    first = projects.project_context(store, "p", "project", transcript=True, before=3)
    assert "Answer 0" in first and "Question 1" not in first
    with pytest.raises(ValueError):
        change(store, "master", version_id=version)
    assert store.load("p") == before
    assert change(store, "close")["closed"]
    with pytest.raises(ValueError):
        upload(store)
    assert not change(store, "reopen")["closed"]
    graded = grade(store, version)
    assert graded["versions"][0]["score"] == 0 and not graded["mastered"]
    assert graded["versions"][0]["anchor_count"] == 1
    assert "anchors" not in graded["versions"][0]
    with pytest.raises(ValueError):
        grade(store, version)
    change(store, "master", version_id=version)
    assert store.load("p").pending_question == before.pending_question
    assert store.get_active_interaction("p").interaction_id == "open"
    assert change(store, "close")["mastered"]


def test_only_explicit_selection_replaces_or_releases_pinned_evidence(store):
    first = upload(store)
    grade(store, first)
    change(store, "master", version_id=first)
    new = upload(store, contents=b"return result")
    result = grade(store, new, quote="return result")
    assert result["review_version_id"] == first
    assert store.load("p").project_mastery["project"].anchors[0].quote == "return value"
    with pytest.raises(ValueError):
        change(store, "delete", version_id=first)
    result = change(store, "master", version_id=new)
    assert result["review_version_id"] == new
    assert store.load("p").project_mastery["project"].anchors[0].quote == "return result"
    change(store, "delete", version_id=first)
    assert not change(store, "revoke")["mastered"]
    assert not store.load("p").repetition_states
    change(store, "delete", version_id=new)
    assert not projects.workspace(store, "p", "project")["versions"]


def test_discussion_only_project_and_paused_review_do_not_schedule(store):
    version = upload(store, "optional")
    grade(store, version, key="optional")
    previous = projects.workspace(store, "p", "optional")
    with pytest.raises(ValueError):
        change(store, "master", key="optional", version_id=version)
    assert previous == projects.workspace(store, "p", "optional")
    project = upload(store)
    grade(store, project, quote=None)
    assert change(store, "master", version_id=project)["mastered"]
    assert not store.load("p").review_queue


def test_archival_and_outline_removal_preserve_files_but_stop_writes(store):
    version = upload(store)
    grade(store, version)
    change(store, "master", version_id=version)
    store.set_topic_status("p", "archived", expected_revision=store.load("p").version)
    assert projects.workspace(store, "p", "project")["archived"]
    with pytest.raises(ArchivedTopicError):
        change(store, "close")
    store.set_topic_status("p", "active", expected_revision=store.load("p").version)
    modules = store.load("p").modules
    del modules[0].knowledge_points[1]
    revised = LearningService(store).replace_modules_for_path("p", modules)
    assert not revised.project_mastery and not revised.review_queue
    state = projects.workspace(store, "p", "project")
    assert state["removed"] and state["messages"] and state["versions"][0]["score"] == 0
    assert any(item["removed"] for item in projects.list_workspaces(store, "p")["projects"])
    assert projects.download(store, "p", "project", version, 0)[1] == b"return value"
    with pytest.raises(ValueError):
        change(store, "delete", version_id=version)


@pytest.mark.asyncio
async def test_main_thread_sees_summary_by_default_and_transcript_on_request(store, monkeypatch):
    monkeypatch.setattr(tools, "_new_service", lambda: LearningService(store))
    version = upload(store)
    change(
        store,
        "chat",
        message="Explain the base case.",
        version_id=version,
        reply={"content": "Detailed explanation.", "summary": "Base case still open."},
    )
    status = tools.MasteryStatusTool()
    ctx = {"_mastery_path_id": "p", "_mastery_session_mode": "study"}
    brief = await status.execute(**ctx, _working_brief=True)
    assert "Base case still open." in brief.content and "Detailed explanation." not in brief.content
    full = await status.execute(**ctx, project_transcript="project")
    assert "Detailed explanation." in json.loads(full.content)["project_transcript"]
    assert "return value" not in full.content
    assert not (await status.execute(**ctx, project_transcript="main")).success
