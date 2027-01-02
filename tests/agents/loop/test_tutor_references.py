"""Only visible claims and settled question keys can publish source links."""

from types import SimpleNamespace

import pytest

from deeptutor.agents.loop.tutor_references import grade_references, references
from deeptutor.core.context import UnifiedContext
from deeptutor.core.tool_protocol import ToolResult
from deeptutor.runtime.agentic.tool_dispatch import dispatch_tool_calls
from deeptutor.runtime.stream_bus import StreamBus
from deeptutor.services.rag.source_pages import SourceRef, public_source
from deeptutor.tools.web_fetch import _extract_readable


def page(number):
    return SourceRef(kb_ref="kb one", document_key="unit/a b.pdf",
                     source_digest="f" * 64, page_index=number - 1)


@pytest.mark.asyncio
async def test_private_search_results_and_visible_markers_only():
    class Search:
        async def execute(self, name, **kwargs):
            return ToolResult(
                content="summary",
                sources=[
                    {"type": "web", "title": "Unused", "url": "https://unused.invalid/"},
                    {"type": "web", "title": "Proof", "url": "https://example.org/proof"},
                    {"type": "web", "title": "Bad", "url": "javascript:void(0)"},
                ],
                metadata={"citations": [{"url": "https://example.org/proof", "snippet": "Banach"}]},
            )

    context = UnifiedContext(session_id="one", user_message="example")
    index = references(context)
    stream = StreamBus()
    outcome = await dispatch_tool_calls(
        tool_calls=[{"id": "call1", "name": "web_search", "arguments": '{"query":"q"}'}],
        context=context, stream=stream, source="chat", stage="responding",
        iteration_index=0, registry=Search(), model_source_note=index.tool_note,
    )
    message = outcome.tool_messages[0]["content"]
    assert "〔2〕" in message and "https://example.org/proof" in message and "Banach" in message
    assert "javascript:" not in message
    assert "〔2〕" in index.note([{"type": "web", "url": "https://example.org/proof"}])
    assert "〔3〕" in index.note([public_source(page(4))])
    await stream.content("Do not publish this marker 〔1〕", source="other", stage="responding")
    await stream.content("Claim 〔2", source="chat", stage="responding")
    await stream.content("〕〔2〕〔77〕", source="chat", stage="responding")
    await index.publish(stream, "chat", "responding")
    await stream.content("Another claim 〔3〕", source="chat", stage="responding")
    await index.publish(stream, "chat", "responding")
    await index.publish(stream, "chat", "responding")
    await stream.close()
    events = [event async for event in stream.subscribe()]
    public = [row for event in events if event.type == "sources" for row in event.metadata["sources"]]
    assert [row["number"] for row in public] == [2, 3]
    assert public[0]["url"] == "https://example.org/proof" and "snippet" not in public[0]
    assert public[1]["page"] == 4 and "source_hash=" in public[1]["preview_url"]
    assert "〔2〕" not in next(e.content for e in events if e.type == "tool_result")
    assert not references(UnifiedContext(session_id="one")).entries


def test_grade_references_keep_only_verified_pages():
    q = SimpleNamespace(source_evidence={
        "sources": [{"ref": page(i).model_dump()} for i in (9, 12)],
        "assessment_contract": {"citations": [{"index": 1}, {"index": 1}, {"index": 3}]},
    })
    rows = grade_references(q)
    assert len(rows) == 1 and rows[0]["url"].endswith("a%20b.pdf#page=12")
    assert "source_hash=" + "f"*64 in rows[0]["preview_url"]
    assert "source_ref" not in rows[0]
    assert grade_references(SimpleNamespace(source_evidence={})) == []


def test_index_labels_use_physical_pages_and_keep_disk_paths_private():
    index = references(UnifiedContext())
    hint = index.note([{
        "type": "rag", "kb_name": "kb", "document_key": "doc.pdf", "source": "D:/private/doc.pdf",
        "page": "vii", "page_index": 11, "source_digest": "e" * 64,
    }])
    assert "private" not in hint
    item = next(iter(index.entries.values()))
    assert item["page"] == 12 and "page=12" in item["preview_url"]


def test_no_urls_for_skipped_queries_or_arbitrary_paths():
    index = references(UnifiedContext())
    assert not index.note([
        {"type": "rag", "query": "echo", "kb_name": "kb"},
        {"type": "rag", "kb_name": "kb", "source": "../invalid.pdf"},
        {"type": "web", "url": "file:///private"},
        {"type": "web", "url": "https://token@example.org"},
        {"type": "web", "url": "http://[bad-url"},
    ])
    assert not index.tool_note("rag", {"success": False, "sources": [public_source(page(2))]})


def test_math_in_article_html_is_preserved_once():
    text = r"""<article>
      <p>Consider t<sub>k</sub><sup>2</sup> and <script type="math/tex">x^2</script> here.</p>
      <script type="application/javascript">unused()</script>
      <p><span class="katex"><math><annotation encoding="application/x-tex">\frac{x}{y}</annotation></math>
      <span>duplicate</span></span> and <math alttext="x^3">duplicate</math></p>
      <p><script type="math/tex; mode=display">\sum_{i=1}^n i</script></p>
    </article>"""
    _, body = _extract_readable(text)
    assert "t_{k}^{2}" in body and "$x^2$ here." in body
    assert body.count(r"\frac{x}{y}") == 1 and "$x^3$" in body
    assert "$$\n\\sum_{i=1}^n i\n$$" in body
    assert "unused()" not in body and "duplicate" not in body
    _, body = _extract_readable("<p><math><mfrac><mi>x</mi><mn>2</mn></mfrac></math></p>")
    assert r"\frac{x}{2}" in body
