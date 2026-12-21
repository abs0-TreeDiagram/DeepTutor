"""A file selection bounds tutoring even when the model omits source_path."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock

import pymupdf
import pytest

from deeptutor.agents.loop.pipeline import AgenticLoopPipeline
from deeptutor.capabilities.mastery.loop import MasteryLoopCapability
from deeptutor.capabilities.mastery.pipeline import MasteryLoopPipeline
from deeptutor.core.context import UnifiedContext
from deeptutor.learning.models import LearningProgress, TopicMetadata, TopicSource
from deeptutor.learning.storage import LearningStore
from deeptutor.learning.visual_practice import prepare_visual
from deeptutor.multi_user.knowledge_access import current_kb_manager
from deeptutor.multi_user.models import CurrentUser, UserScope
from deeptutor.multi_user.paths import user_context
from deeptutor.runtime.registry.tool_registry import ToolRegistry
from deeptutor.tools.builtin import KbFilesTool, KnowledgeFrontierTool, RAGTool
from tests.agents.chat.test_agent_loop import (
    _isolated_runtime as _isolated_runtime,
)
from tests.agents.chat.test_agent_loop import (
    _llm_chunk,
    _run,
    _ScriptedChatClient,
)


@pytest.fixture
def course(tmp_path, monkeypatch):
    monkeypatch.delenv("DEEPTUTOR_WORKSPACE_ROOT", raising=False)
    user = CurrentUser("course", "course", "admin", UserScope("admin", "course", tmp_path))
    with user_context(user):
        manager = current_kb_manager()
        for name in ("kb", "other"):
            raw = Path(manager.base_dir) / name / "raw"
            (raw / "study").mkdir(parents=True)
            for path in ("original.pdf", "course.pdf", "study/course.pdf"):
                with pymupdf.open() as pdf:
                    page = pdf.new_page()
                    page.insert_text((50, 50), f"{name} {path}")
                    pdf.save(raw / path)
            (raw / "notes.md").write_text("A note", encoding="utf-8")
            manager.register_knowledge_base(name, description="course materials")
        LearningStore().save(LearningProgress(book_id="course"))
        yield Path(manager.base_dir)


def _file(kb="kb", path=r"study\course.pdf"):
    return TopicSource(
        id=f"{kb}#{path}",
        kind="file",
        source_id="locator",
        label="Course",
        metadata={"kb_name": kb, "path": path},
    )


async def _turn(monkeypatch, *sources):
    LearningStore().put_topic(TopicMetadata(path_id="course"), list(sources))
    context = UnifiedContext(
        knowledge_bases=["unexpected", "account:kb:kb", "kb"],
        user_message="explain",
        metadata={"mastery_mode": True, "mastery_path_id": "course"},
    )
    monkeypatch.setattr(AgenticLoopPipeline, "run", AsyncMock(return_value={}))
    pipeline = MasteryLoopPipeline.__new__(MasteryLoopPipeline)
    await pipeline.run(context, None)
    return context


def _bind(context, name="rag", kb_name="kb", **kwargs):
    return MasteryLoopCapability().augment_kwargs(
        name, {"kb_name": kb_name, **kwargs}, context
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["outline", "study"])
async def test_tutor_receives_only_course_material_in_both_modes(course, monkeypatch, mode):
    LearningStore().put_topic(TopicMetadata(path_id="course"), [_file()])
    context = UnifiedContext(
        session_id="synthetic",
        user_message="Explain",
        knowledge_bases=["account:kb:kb"],
        metadata={
            "mastery_mode": True,
            "mastery_path_id": "course",
            "mastery_session_mode": mode,
        },
    )
    search = AsyncMock(
        return_value={
            "answer": "From the selected tutorial",
            "sources": [{"document_key": "study/course.pdf"}],
        }
    )
    monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
    call = {
        "id": "lookup",
        "name": "rag",
        "arguments": json.dumps({"kb_name": "kb", "query": "explain"}),
    }
    client = _ScriptedChatClient(
        [
            [_llm_chunk(tool_calls=[call], finish_reason="tool_calls")],
            [_llm_chunk(content="Done.", finish_reason="stop")],
        ]
    )
    pipeline = MasteryLoopPipeline(language="en")
    pipeline.registry = ToolRegistry()
    pipeline.registry.register(RAGTool())
    monkeypatch.setattr(pipeline, "_compose_enabled_tools", lambda _: ["rag"])
    monkeypatch.setattr(pipeline, "_build_openai_client", lambda: client)
    await _run(pipeline, context)
    search.assert_awaited_once()
    assert search.await_args.kwargs["document_keys"] == ["study/course.pdf"]
    history = json.dumps(client.calls[-1]["messages"])
    assert "From the selected tutorial" in history and "original.pdf" not in history


@pytest.mark.asyncio
async def test_course_selects_one_file_even_without_a_path(course, monkeypatch):
    ctx = await _turn(monkeypatch, _file())
    assert ctx.knowledge_bases == ["kb"]
    pipe = MasteryLoopPipeline.__new__(MasteryLoopPipeline)
    pipe.language = "en"
    # The unbound pre-pass and SDK bundles would search the whole library.
    assert await pipe._retrieve_kb_seed_block(ctx, None) == ""
    assert await pipe._pageindex_sdk_tool_bundles(ctx) == []
    await pipe._prepare_kb_manifests(ctx)
    note = pipe._kb_manifest_system_note()
    assert "selected files only" in note and "study/course.pdf" in note
    assert "original.pdf" not in note
    listed = await KbFilesTool().execute(**_bind(ctx, "kb_files", pattern="*.pdf", limit=1))
    assert listed.metadata["total"] == 1 and listed.metadata["listed"] == ["study/course.pdf"]
    assert not (await KnowledgeFrontierTool().execute(**_bind(ctx, "knowledge_frontier"))).success

    search = AsyncMock(
        return_value={"answer": "scoped", "sources": [{"document_key": "study/course.pdf"}]}
    )
    monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
    result = await RAGTool().execute(
        **_bind(ctx, query="explain", document_keys=["original.pdf"], _kb_document_scope={})
    )
    assert result.success and result.content == "scoped"
    assert search.await_args.kwargs["document_keys"] == ["study/course.pdf"]
    for path in ("course.pdf", "study/../original.pdf", "study/COURSE.pdf"):
        assert not (await RAGTool().execute(**_bind(ctx, query="x", source_path=path))).success
    with pytest.raises(ValueError, match="not attached"):
        await RAGTool().execute(**_bind(ctx, query="x", kb_name="other"))
    search.assert_awaited_once()


@pytest.mark.asyncio
async def test_mixed_selection_narrows_independently_per_library(course, monkeypatch):
    ctx = await _turn(monkeypatch, _file(), _file(path="notes.md"), _file("other"))
    search = AsyncMock(
        return_value={
            "answer": "mixed",
            "sources": [
                {"document_key": "study/course.pdf"},
                {"source": str(course / "kb/raw/notes.md")},
            ],
        }
    )
    monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
    result = await RAGTool().execute(**_bind(ctx, query="explain"))
    assert result.success and len(result.sources) == 2
    assert search.await_args.kwargs["document_keys"] == ["study/course.pdf", "notes.md"]
    search.return_value = {"answer": "note", "sources": [{"source": "notes.md"}]}
    result = await RAGTool().execute(**_bind(ctx, query="explain", source_path="notes.md"))
    assert result.success and search.await_args.kwargs["document_keys"] == ["notes.md"]
    result = await RAGTool().execute(**_bind(ctx, query="explain", kb_name="other"))
    assert not result.success and search.await_args.kwargs["document_keys"] == ["study/course.pdf"]
    assert not result.sources and "note" not in result.content

    whole = TopicSource(id="whole", kind="knowledge_base", label="All", source_id="kb")
    mixed = await _turn(monkeypatch, whole, _file(), _file("other"))
    assert mixed.runtime.kb_document_scope == {"other": ("study/course.pdf",)}
    assert (await RAGTool().execute(**_bind(mixed, query="explain"))).success
    assert "document_keys" not in search.await_args.kwargs


@pytest.mark.asyncio
async def test_foreign_or_unverified_results_are_withheld(course, monkeypatch):
    ctx = await _turn(monkeypatch, _file())
    for result in (
        {"sources": []},
        {"sources": [{"document_key": "study/course.pdf"}, {"content": "foreign"}]},
        {"sources": [{"document_key": "study/course.pdf"}, {"document_key": "original.pdf"}]},
        {"error_type": "document_scope_unsupported", "sources": [{"source": "original.pdf"}]},
    ):
        search = AsyncMock(return_value={"answer": "untrusted", **result})
        monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
        answer = await RAGTool().execute(**_bind(ctx, query="explain"))
        assert not answer.success and not answer.sources
        assert "untrusted" not in answer.content and "original.pdf" not in str(answer.metadata)
        search.assert_awaited_once()


@pytest.mark.asyncio
async def test_exact_page_and_visual_quiz_obey_file_selection(course, monkeypatch):
    ctx = await _turn(monkeypatch, _file())
    page = await RAGTool().execute(**_bind(ctx, query="inspect", page=1))
    assert page.success and page.sources[0]["file_name"] == "study/course.pdf"
    refused = await RAGTool().execute(
        **_bind(ctx, query="inspect", source_path="original.pdf", page=1)
    )
    assert not refused.success and not refused.sources
    quiz = _bind(ctx, "mastery_quiz")
    with pytest.raises(ValueError, match="course"):
        prepare_visual(
            {"sources": [{"kb_name": "kb", "source_path": "original.pdf", "page": 1}]},
            expected_answer="a",
            options={},
            attached_kbs=quiz["_attached_kb_names"],
            document_scope=quiz["_kb_document_scope"],
        )
    _bind(ctx, "mastery_switch")["_bind_active_path"]("next")
    with pytest.raises(ValueError, match="not attached"):
        await RAGTool().execute(**_bind(ctx, query="inspect", page=1))


@pytest.mark.asyncio
async def test_missing_file_does_not_fall_back_to_the_library(course, monkeypatch):
    (course / "kb" / "raw" / "study" / "course.pdf").unlink()
    ctx = await _turn(monkeypatch, _file())
    search = AsyncMock()
    monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
    result = await RAGTool().execute(**_bind(ctx, query="explain"))
    assert not result.success and result.metadata["error_type"] == "source_unavailable"
    search.assert_not_awaited()

    monkeypatch.setattr(
        "deeptutor.multi_user.knowledge_access.resolve_kb_metadata",
        lambda ref: {"type": "obsidian"},
    )
    stale = await _turn(monkeypatch, _file())
    assert stale.knowledge_bases == []
    with pytest.raises(ValueError, match="not attached"):
        await KbFilesTool().execute(**_bind(stale, "kb_files"))


@pytest.mark.asyncio
async def test_invalid_saved_paths_never_reach_retrieval(course, monkeypatch):
    outside = course / "other" / "raw" / "original.pdf"
    search = AsyncMock()
    monkeypatch.setattr("deeptutor.tools.rag_tool.rag_search", search)
    for path in ("../../other/raw/original.pdf", str(outside)):
        ctx = await _turn(monkeypatch, _file(path=path))
        answer = await RAGTool().execute(**_bind(ctx, query="explain"))
        assert not answer.success and answer.metadata["error_type"] == "source_unavailable"
    search.assert_not_awaited()
