"""Use the regular KB upload pipeline in an isolated account with a local index stub."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from deeptutor.api.routers import knowledge, mastery_tutorials
from deeptutor.knowledge import add_documents
from deeptutor.learning.tutorial_writer import prepare_sources
from deeptutor.multi_user.knowledge_access import current_kb_manager
from deeptutor.services import config
from deeptutor.services.workspace.knowledge import qualified_kb_id


@pytest.mark.asyncio
async def test_publish_indexes_exact_document_in_mixed_library(as_user, monkeypatch, tmp_path):
    monkeypatch.setattr(config, "load_config_with_main", lambda *_args: {})
    monkeypatch.setattr(knowledge, "_assert_provider_ready", lambda *_args: None)
    monkeypatch.setattr(knowledge, "_freeze_append_indexing", lambda *_args: None)
    monkeypatch.setattr(add_documents, "has_ready_provider_index", lambda *_args: True)
    indexed = []

    async def index(adder, files):
        for path in files:
            indexed.append(path.name)
            adder._record_successful_hash(path)
        return SimpleNamespace(processed_count=len(files), has_failures=False)

    monkeypatch.setattr(knowledge.DocumentAdder, "process_new_documents", index)
    with as_user("owner", role="admin"):
        manager = current_kb_manager()
        raw = Path(manager.base_dir) / "math" / "raw"
        raw.mkdir(parents=True)
        (raw / "notes.md").write_text("source")
        (raw / "another.md").write_text("second")
        manager.config = manager._load_config()
        manager.config.setdefault("knowledge_bases", {})["math"] = {
            "path": "math",
            "rag_provider": "llamaindex",
            "status": "ready",
        }
        manager._save_config()
        ref = qualified_kb_id("math")
        prepare_sources(tmp_path, [{"kb": ref, "path": ""}])
        manifest = json.loads((tmp_path / "sources.json").read_text(encoding="utf-8"))
        assert {doc["path"] for doc in manifest} == {"notes.md", "another.md"}
        pdf = tmp_path / "review.pdf"
        pdf.write_bytes(b"%PDF-1.4\n% synthetic payload\n%%EOF")
        project = {"target": ref, "proposal": {"title": "数学完全教程"}, "id": "abcdef1234"}
        source = await mastery_tutorials._publish(tmp_path, project)
        assert source["kind"] == "file"
        assert source["metadata"]["kb_name"] == ref
        assert [source["metadata"]["path"]] == indexed
        assert (raw / indexed[0]).read_bytes() == pdf.read_bytes()
        assert (raw / "another.md").read_text() == "second"
        assert await mastery_tutorials._publish(tmp_path, project, verify_only=True) == source
        assert len(indexed) == 1
