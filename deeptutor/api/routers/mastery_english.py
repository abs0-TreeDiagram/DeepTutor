"""English learning alongside knowledge-point based paths in the mastery library."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from deeptutor.core.turn_request import LLMSelection
from deeptutor.learning import english_tutor as tutor
from deeptutor.learning.english_proof import check_paper, imported, proofread
from deeptutor.learning.english_store import (
    Conflict,
    EnglishStore,
    clean,
    matches,
    passage,
    reading,
)

router = APIRouter(prefix="/english")
Scope = Literal["beijing", "shanghai", "culture", "science", "general"]


class EnglishSettings(BaseModel):
    title: str = Field(max_length=100)
    interests: str = Field(default="", max_length=1200)
    llm_selection: LLMSelection | None = None


class EnglishSearch(BaseModel):
    scope: Scope
    query: str = Field(default="", max_length=200)


class EnglishSource(BaseModel):
    scope: Scope = "general"
    url: str = Field(default="", max_length=4096)
    title: str = Field(default="", max_length=180)
    text: str = Field(default="", max_length=50000)
    proof_id: str = Field(default="", max_length=40)
    target: str = Field(default="", max_length=160)


class EnglishOperation(BaseModel):
    revision: int = Field(ge=1)
    companion: str | None = Field(default=None, max_length=256)
    action: Literal[
        "generate",
        "import",
        "remove_article",
        "ask",
        "lookup",
        "remembered",
        "unsure",
        "pause",
        "resume",
        "remove_term",
        "prompt",
        "feedback",
        "help",
        "save",
        "remove_writing",
        "edit",
        "archive",
        "restore",
    ]
    article_id: str = Field(default="", max_length=40)
    entry_id: str = Field(default="", max_length=40)
    writing_id: str = Field(default="", max_length=40)
    mode: Literal["translation", "essay", "free"] = "free"
    question: str = Field(default="", max_length=2000)
    topic: str = Field(default="", max_length=4000)
    text: str = Field(default="", max_length=50000)
    quote: str = Field(default="", max_length=4000)
    context: str = Field(default="", max_length=5000)
    title: str = Field(default="", max_length=180)
    url: str = Field(default="", max_length=4096)
    proof_id: str = Field(default="", max_length=40)
    interests: str = Field(default="", max_length=1200)
    llm_selection: LLMSelection | None = None


@contextmanager
def errors():
    try:
        yield
    except Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(404, "课程或内容已不存在，请刷新列表。") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def active(state):
    if state["course"]["archived"]:
        raise Conflict("这门课程已归档，请先恢复课程。")


def find(items, key):
    for item in items:
        if item["id"] == key:
            return item
    raise KeyError(key)


def public(state):
    return {k: state[k] for k in ("course", "articles", "entries", "writings")}


@router.get("")
def list_courses():
    return EnglishStore().list_courses()


@router.post("")
def create(payload: EnglishSettings):
    with errors():
        return EnglishStore().create(**payload.model_dump())


@router.delete("/{course_id}")
def delete(course_id: str, revision: int):
    with errors():
        EnglishStore().delete(course_id, revision)
        return {"deleted": True}


@router.get("/{course_id}")
def shelf(course_id: str):
    with errors():
        store = EnglishStore()
        state = store.load(course_id)
        if not state["course"]["archived"]:
            store.recommend(state, tutor.due_entries(state, 12))
        return public(state)


@router.get("/{course_id}/articles/{article_id}")
def get_reading(course_id: str, article_id: str):
    with errors():
        store = EnglishStore()
        return reading(store.article(course_id, article_id), store.load(course_id)["entries"])


@router.post("/{course_id}/search")
async def search(course_id: str, payload: EnglishSearch):
    from deeptutor.learning.english_sources import search_articles

    with errors():
        store = await asyncio.to_thread(EnglishStore)
        state = await asyncio.to_thread(store.load, course_id)
        active(state)
        # Search providers receive only the explicit search terms. Rank hits locally.
        results = await search_articles(payload.scope, payload.query)
        due = tutor.due_entries(state, 15)
        return sorted(
            results,
            key=lambda row: sum(bool(matches(e["phrase"], row["snippet"])) for e in due),
            reverse=True,
        )


@router.post("/{course_id}/fetch")
async def fetch(course_id: str, payload: EnglishSource):
    from deeptutor.learning.english_sources import fetch_article

    with errors():
        store = await asyncio.to_thread(EnglishStore)
        active(await asyncio.to_thread(store.load, course_id))
        article = await fetch_article(payload.url)
        paper = check_paper(payload.scope, payload.title, article)
        article.update(paper=paper, note="网页或 PDF 提取文本，请对照来源。")
        token = await asyncio.to_thread(store.cache, course_id, article)
        return dict(**article, proof_id=token)


@router.post("/{course_id}/proof")
async def proof(course_id: str, payload: EnglishSource):
    with errors():
        store = await asyncio.to_thread(EnglishStore)
        state = await asyncio.to_thread(store.load, course_id)
        active(state)
        text = clean(payload.text, 50000, "待校对内容")
        if payload.proof_id:
            article = await asyncio.to_thread(store.preview, course_id, payload.proof_id)
        else:
            article = dict(title=payload.title, url="", text=text, paper="")
        result = await proofread(state["course"], text, payload.title, payload.target)
        article["note"] = result["note"]
        token = await asyncio.to_thread(store.cache, course_id, article)
        return dict(**result, proof_id=token)


async def run(store, cid, request):
    state = await asyncio.to_thread(store.load, cid, request.revision)
    cmd = request.model_dump()
    action = request.action
    course = state["course"]
    if action != "restore":
        active(state)
    result, changes = {}, {}
    article = None
    if action in ("restore", "archive"):
        course["archived"] = action == "archive"
    elif action == "edit":
        if request.companion is not None:
            from deeptutor.services.persona.companion import conversation_choice

            course["companion"] = await asyncio.to_thread(conversation_choice, request.companion)
        course.update(
            title=clean(request.title, 100, "课程名称"),
            interests=request.interests.strip(),
            llm_selection=cmd["llm_selection"],
        )
    elif action in ("generate", "import"):
        if action == "generate":
            article = await tutor.generate(state, request.topic)
        else:
            article = await asyncio.to_thread(imported, store, cid, cmd)
            changes["proof_id"] = request.proof_id
        changes["new"] = article
    elif action == "remove_article":
        state["articles"].remove(find(state["articles"], request.article_id))
        changes["remove"] = request.article_id
        # A citation may outlive a source. Keep the copied sentence, clear its link.
        for e in state["entries"]:
            for h in e["history"]:
                if h["article_id"] == request.article_id:
                    h["article_id"] = ""
    elif action in ("lookup", "ask"):
        article = await asyncio.to_thread(store.article, cid, request.article_id)
        if action == "ask":
            result["answer"] = await tutor.discuss(state, article, cmd)
            changes["changed"] = article
        else:
            result.update(await tutor.explain(state, article, cmd))
    elif action == "prompt":
        result["topic"] = await tutor.writing_prompt(state, request.mode, request.topic)
        return {**public(state), **result}
    elif action == "help":
        if len(request.text) > 16000:
            raise ValueError("稿件最多 16000 个字符。")
        result.update(await tutor.writing_help(state, cmd))
    elif action in ("feedback", "save"):
        result["answer"] = await tutor.save_writing(state, cmd)
    elif action == "remove_writing":
        state["writings"].remove(find(state["writings"], request.writing_id))
    else:
        entry = find(state["entries"], request.entry_id)
        if action == "remove_term":
            state["entries"].remove(entry)
            state.get("offered", {}).pop(entry["id"], None)
        elif action in ("pause", "resume"):
            entry["paused"] = action == "pause"
        elif action in ("remembered", "unsure"):
            if request.article_id:
                article = await asyncio.to_thread(store.article, cid, request.article_id)
            tutor.encounter(
                entry,
                action,
                article=article,
                title="个人记录",
                sentence=passage(article["text"], entry["phrase"]) if article else "",
            )
    await asyncio.to_thread(store.commit, state, **changes)
    if article:
        result["reading"] = reading(article, state["entries"])
    return {**public(state), **result}


@router.post("/{course_id}")
async def change(course_id: str, payload: EnglishOperation):
    with errors():
        return await run(await asyncio.to_thread(EnglishStore), course_id, payload)
