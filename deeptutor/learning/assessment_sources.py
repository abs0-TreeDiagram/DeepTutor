"""Prepare short selectable passages and bounded PDF batches for mastery assessment."""

from __future__ import annotations

from collections.abc import Iterator
import json
import re

_DISPLAY_MATH = re.compile(r"(\$\$.*?\$\$|\\\[.*?\\\])", re.DOTALL)
_PARAGRAPH = re.compile(r"\r?\n[ \t]*\r?\n")
_PASSAGE_LIMIT = 800


def _pieces(text: str) -> Iterator[str]:
    """Keep formulas and paragraph interiors intact, including whitespace and LaTeX."""
    for i, block in enumerate(_DISPLAY_MATH.split(text)):
        if i % 2:
            yield block
            continue
        for paragraph in _PARAGRAPH.split(block):
            paragraph = paragraph.strip()
            while len(paragraph) > _PASSAGE_LIMIT:
                # Some parsers return the entire page as one paragraph.
                window = paragraph[:_PASSAGE_LIMIT]
                boundary = max(window.rfind(mark) for mark in ("\n", "。", ". ", " "))
                end = boundary + 1 if boundary >= _PASSAGE_LIMIT // 2 else _PASSAGE_LIMIT
                yield paragraph[:end].rstrip()
                paragraph = paragraph[end:].lstrip()
            if paragraph:
                yield paragraph


def numbered_sources(sources: list[dict], ids: Iterator[int]) -> list[dict]:
    """Each ID belongs to exactly one source of one question in this group."""
    result = []
    for index, source in enumerate(sources):
        text = source.get("text") or ""
        excerpt = source.get("quote") or ""
        passages = [{"id": next(ids), "text": part} for part in _pieces(text)]
        # Older lesson packets may carry an excerpt without the full text.
        if excerpt and excerpt not in text:
            passages.extend({"id": next(ids), "text": part} for part in _pieces(excerpt))
        result.append({"index": index, "ref": source["ref"], "passages": passages})
    return result


def page_key(source: dict) -> str:
    """Different search hits on the same PDF view need only one rendered image."""
    ref = source["ref"]
    if "document_key" in ref and "page_index" in ref:
        ref = {k: v for k, v in ref.items() if k not in ("node_id", "page_label")}
    return json.dumps(ref, sort_keys=True)


def page_batches(items: list[dict]) -> list[list[dict]]:
    """Pack whole questions together, preferring pages already requested."""
    from deeptutor.learning.lesson_evidence import MAX_LESSON_PAGES

    batches: list[list[dict]] = []
    pages: list[set[str]] = []
    for item in items:
        sources = item.get("source_evidence", item).get("sources", [])
        keys = {page_key(source) for source in sources}
        fits = [i for i, seen in enumerate(pages) if len(seen | keys) <= MAX_LESSON_PAGES]
        if fits:
            best = min(fits, key=lambda i: len(keys - pages[i]))
            batches[best].append(item)
            pages[best].update(keys)
        else:
            batches.append([item])
            pages.append(keys)
    return batches
