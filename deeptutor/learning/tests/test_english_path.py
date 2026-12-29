"""Run English course requests against a temporary database with no live services."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from deeptutor.api.routers import mastery_english as api
from deeptutor.learning import english_sources, english_store, english_tutor
from deeptutor.learning.english_store import DAY, SAMPLES, EnglishStore

URL = "https://reading.example/2025"
PAPER = "北京市2025年高三英语一模"
PHRASE = "to spare"
TEXT = (
    "An hour before the evening concert, the pianist realised that the orchestra "
    "had been sent to another theatre. With little time to spare, she asked the "
    "audience to choose a piece of music for her to play alone. A child raised "
    "his hand and described a song that his grandfather had taught him."
)


@pytest.fixture
def env(tmp_path, monkeypatch):
    clock = SimpleNamespace(now=1_800_000_000)
    clock.time = lambda: clock.now
    for module in (english_tutor, english_store):
        monkeypatch.setattr(module, "time", clock)
    model = AsyncMock(return_value={})
    search = AsyncMock(return_value=[])
    fetch = AsyncMock(return_value=dict(url=URL, title=PAPER, text=TEXT))
    monkeypatch.setattr(english_tutor, "complete", model)
    monkeypatch.setattr(english_sources, "search_articles", search)
    monkeypatch.setattr(english_sources, "fetch_article", fetch)
    monkeypatch.setattr(api, "EnglishStore", lambda: EnglishStore(tmp_path))
    app = FastAPI()
    app.include_router(api.router)
    with TestClient(app) as client:
        yield SimpleNamespace(
            client=client,
            clock=clock,
            model=model,
            search=search,
            fetch=fetch,
            store=EnglishStore(tmp_path),
        )


class Course:
    """Carry the last successful revision as one browser tab would."""

    def __init__(self, client):
        self.client = client
        response = client.post("/english", json={"title": " 六级 ", "interests": "个人兴趣"})
        assert response.status_code == 200, response.text
        self.meta = response.json()
        self.path = "/english/" + self.meta["id"]

    def get(self, suffix="", status=200):
        response = self.client.get(self.path + suffix)
        assert response.status_code == status, response.text
        return response.json()

    def post(self, suffix, status=200, **data):
        response = self.client.post(self.path + suffix, json=data)
        assert response.status_code == status, response.text
        return response.json()

    def act(self, action, status=200, **data):
        data.setdefault("revision", self.meta["revision"])
        result = self.post("", status, action=action, **data)
        if status == 200:
            self.meta = result["course"]
        return result

    def lookup(self, model):
        model.return_value = {"answer": "表示有时间剩余。", "meaning": "剩余的"}
        article = self.get()["articles"][0]
        result = self.act("lookup", article_id=article["id"], quote=PHRASE)
        return result["entries"][0]


@pytest.fixture
def course(env):
    return Course(env.client)


def test_english_companion_only_changes_tutor_replies(env, course):
    course.act("edit", title="英语", companion="@dito")
    assert course.get()["course"]["companion"] == "@dito"
    course.lookup(env.model)
    assert "Dito" in env.model.await_args.args[1]
    course.act("edit", title="英语", companion="@none")
    course.lookup(env.model)
    assert "Dito" not in env.model.await_args.args[1]
    course.act("edit", title="英语", companion="invalid", status=422)


def test_course_lifecycle_and_cascading_delete(env, course):
    client = env.client
    assert client.post("/english", json={"title": "  "}).status_code == 422
    assert client.get("/english").json() == [course.meta]
    assert course.meta["title"] == "六级" and course.meta["revision"] == 1
    articles = course.get()["articles"]
    assert len(articles) == course.meta["article_count"] == len(SAMPLES)
    assert all("text" not in a and "messages" not in a for a in articles)
    selection = {"profile_id": "profile", "model_id": "tutor", "reasoning_effort": "low"}
    course.act("edit", title="英语竞赛", llm_selection=selection)
    assert course.get()["course"]["llm_selection"] == selection
    course.act("archive", status=409, revision=1)
    assert client.delete(course.path + "?revision=1").status_code == 409
    course.act("archive")
    assert course.get()["course"]["archived"]
    course.post("/search", status=409, scope="general")
    course.post("/fetch", status=409, url=URL)
    course.post("/proof", status=409, text=TEXT)
    course.act("generate", status=409)
    for operation in (env.model, env.fetch, env.search):
        operation.assert_not_awaited()
    course.act("restore")
    course.post("/fetch", url=URL)
    assert client.delete(course.path, params={"revision": course.meta["revision"]}).json()[
        "deleted"
    ]
    course.get(status=404)
    with env.store.connect() as db:
        for table in ("courses", "readings", "previews"):
            assert not db.execute(f"SELECT 1 FROM {table}").fetchone()


def test_preview_expiry_and_course_isolation(env, course):
    other = Course(env.client)
    aid = course.get()["articles"][0]["id"]
    other.get(f"/articles/{aid}", status=404)
    other.act("ask", status=404, article_id=aid, question="Who?")
    token = course.post("/fetch", url=URL)["proof_id"]
    data = dict(proof_id=token, title=PAPER, text=TEXT)
    other.post("/proof", status=422, **data)
    other.act("import", status=422, **data)
    env.clock.now += DAY + 1
    course.act("import", status=422, **data)
    env.model.assert_not_awaited()
    assert course.get()["course"]["revision"] == other.get()["course"]["revision"] == 1


def test_competing_edit_while_waiting_for_model_discards_late_reply(env, course):
    async def edit_elsewhere(*args, **kwargs):
        state = env.store.load(course.meta["id"])
        state["course"]["title"] = "另一处的修改"
        env.store.commit(state)
        return {"answer": "过期的答复"}

    env.model.side_effect = edit_elsewhere
    aid = course.get()["articles"][0]["id"]
    course.act("ask", status=409, article_id=aid, question="问题")
    assert course.get()["course"]["title"] == "另一处的修改"
    assert not course.get(f"/articles/{aid}")["messages"]


def test_fetch_proof_and_import_preserve_source_and_only_apply_unique_edits(env, course):
    raw = "阅读理解 B\n" + TEXT + "\nQuestions 1–4"
    env.fetch.return_value = dict(url=URL, title=PAPER, text=raw)
    preview = course.post("/fetch", url=URL, scope="beijing")
    assert preview["paper"] == PAPER
    env.model.return_value = {
        "start": TEXT[:55],
        "end": TEXT[-55:],
        "note": "核对拼写。",
        "edits": [
            {"before": "realised", "after": "realized"},
            {"before": "pianist realised", "after": "pianist noticed"},
            {"before": "the", "after": "a"},
            {"before": "not in source", "after": "invented"},
            {"before": "grandfather", "after": "x" * 100},
            {"before": "Questions", "after": "Choices"},
        ],
    }
    proof = course.post("/proof", **preview, target="阅读 B")
    assert env.model.await_args.args[2]["target"] == "阅读 B"
    assert proof["excerpt"] == TEXT and len(proof["edits"]) == 1
    assert proof["corrected"] == TEXT.replace("realised", "realized")
    assert course.get()["course"]["revision"] == 1
    data = dict(title="独奏", text=proof["corrected"], proof_id=proof["proof_id"])
    result = course.act("import", url="https://wrong.example/", **data)
    article = result["reading"]
    assert article["url"] == URL and article["kind"] == "edited"
    assert article["text"] == proof["corrected"] and PAPER in article["note"]
    course.act("import", status=422, **data)
    original = course.act("import", title=PAPER, text=TEXT, proof_id=preview["proof_id"])
    assert original["reading"]["kind"] == "original"


@pytest.mark.parametrize(
    "title,body",
    [
        ("2024 年北京高考英语真题", TEXT),
        ("上海市2025年高三英语一模", TEXT),
        ("英语阅读选文", TEXT),
        (PAPER, "2024年北京高考英语真题\n" + TEXT),
    ],
)
def test_unverified_paper_cannot_be_rescued_by_search_title(env, course, title, body):
    env.fetch.return_value = {"title": title, "url": URL, "text": body}
    course.post("/fetch", status=422, scope="beijing", title=PAPER, url=URL)
    assert course.get()["course"] == course.meta


def test_proof_ambiguous_selection_keeps_entire_text(env, course):
    raw = TEXT + "\n" + TEXT
    env.model.return_value = {"start": TEXT[:40], "end": TEXT[-40:], "note": "需核对。"}
    proof = course.post("/proof", text=raw)
    assert proof["excerpt"] == proof["corrected"] == raw
    assert "确认" in proof["note"]
    course.act("import", status=422, title="选文", text="无英文")
    course.act("import", status=422, title="选文", text=TEXT, url="javascript:alert(1)")
    article = course.act("import", title="选文", text=TEXT)["reading"]
    assert article["kind"] == "pasted" and not article["url"]


def test_pasted_proof_preserves_manual_attribution_without_claiming_fetch(env, course):
    env.model.return_value = {"start": TEXT[:40], "end": TEXT[-40:], "note": "未改动。"}
    proof = course.post("/proof", text=TEXT, url=URL)
    result = course.act("import", title="选文", text=TEXT, url=URL, proof_id=proof["proof_id"])
    assert result["reading"]["kind"] == "pasted" and result["reading"]["url"] == URL
    env.fetch.assert_not_awaited()


def test_discussion_is_article_local_and_lookup_requires_original_quote(env, course):
    first, second = course.get()["articles"][:2]
    aid = first["id"]
    course.act("ask", status=422, article_id=aid, question="含义", quote="missing phrase")
    course.act("lookup", status=422, article_id=aid, quote="missing phrase")
    env.model.assert_not_awaited()
    env.model.return_value = {"answer": "这里指剩余的时间。"}
    answer = course.act("ask", article_id=aid, question="这里是什么意思？", quote=PHRASE)
    messages = course.get(f"/articles/{aid}")["messages"]
    assert messages[0]["quote"] == PHRASE and messages[1]["content"] == answer["answer"]
    assert not course.get("/articles/" + second["id"])["messages"]
    env.model.return_value = {"answer": "整句说明", "save": False}
    response = course.act("lookup", article_id=aid, quote=PHRASE)
    assert not response["entries"]


def test_different_senses_separate_and_invalid_model_output_does_not_commit(env, course):
    text = "He left the bank. The bank was covered with wet grass."
    aid = course.act("import", title="A short walk", text=text)["reading"]["id"]
    args = {"article_id": aid, "quote": "bank"}
    env.model.return_value = {"answer": "金融机构", "meaning": "银行"}
    finance = course.act("lookup", context="He left the bank.", **args)["entry_id"]
    env.model.return_value = {"answer": "水边的陆地", "meaning": "河岸"}
    bank = course.act("lookup", context="The bank was covered with wet grass.", **args)
    inputs = env.model.await_args.args[2]
    assert inputs["senses"] == [{"id": finance, "meaning": "银行"}]
    assert "grass" in inputs["sentence"]
    assert bank["entry_id"] != finance and len(bank["entries"]) == 2
    before = course.get()
    env.model.return_value = {"answer": "缺少义项"}
    course.act("lookup", status=422, **args)
    env.model.return_value = {"title": "Incomplete", "text": "An unfinished sentence."}
    course.act("generate", status=422)
    assert course.get() == before


def test_recent_lookup_does_not_force_early_review(env, course):
    entry = course.lookup(env.model)
    env.clock.now += DAY
    env.model.return_value = {"title": "A concert", "text": TEXT + " " + TEXT}
    result = course.act("generate")
    assert env.model.await_args.args[2]["expressions"] == []
    early = course.act("remembered", article_id=result["reading"]["id"], entry_id=entry["id"])
    assert early["entries"][0]["next_at"] == entry["next_at"]
    assert early["entries"][0]["stage"] == 0


def test_lookup_reencounter_and_removing_source_keep_evidence(env, course):
    entry = course.lookup(env.model)
    eid = entry["id"]
    first = entry["history"][0]
    assert entry["next_at"] == env.clock.now + 2 * DAY
    assert PHRASE in first["sentence"]
    assert not course.get("/articles/" + first["article_id"])["matches"]
    duplicate = course.act("lookup", article_id=first["article_id"], quote=PHRASE.upper())
    assert duplicate["entries"] == [entry]
    env.clock.now += 2 * DAY
    env.model.return_value = {"title": "Time to spare", "text": TEXT + " " + TEXT}
    course.act("generate", status=422)
    env.model.return_value["title"] = "An Unexpected Concert"
    response = course.act("generate", topic="音乐")
    assert env.model.await_args.args[2]["expressions"][0]["context"] == first["sentence"]
    assert response["reading"]["matches"] == [eid]
    assert response["entries"] == [entry] and "offered" not in response
    pair = dict(entry_id=eid, article_id=response["reading"]["id"])
    remembered = course.act("remembered", **pair)["entries"][0]
    assert remembered["next_at"] == env.clock.now + 5 * DAY
    assert remembered["history"][-1]["event"] == "remembered"
    assert course.act("remembered", **pair)["entries"] == [remembered]
    unsure = course.act("unsure", **pair)["entries"][0]
    assert unsure["next_at"] == env.clock.now + 2 * DAY and unsure["stage"] == 0
    cleared = course.act("remove_article", article_id=first["article_id"])["entries"][0]
    assert cleared["history"][0] == {**first, "article_id": ""}
    course.get("/articles/" + first["article_id"], status=404)
    course.act("remove_term", entry_id=eid)
    assert course.meta["term_count"] == 0 and not course.get()["entries"]


def test_proof_keeps_pdf_breaks_even_when_quote_comes_back_on_one_line(env, course):
    raw = TEXT.replace("evening concert", "evening\nconcert")
    env.model.return_value = {"start": TEXT[:52], "end": TEXT[-52:], "note": "核对。"}
    response = course.post("/proof", title="Reading B", text="Header\n" + raw + "\nQuestions")
    assert response["corrected"] == response["excerpt"] == raw


def test_automatic_reading_retries_missing_or_copied_expression_then_gives_it_a_break(env, course):
    entry = course.lookup(env.model)
    env.clock.now += 2 * DAY
    miss = {
        "title": "Copied",
        "text": entry["history"][0]["sentence"] + " " + TEXT.replace(PHRASE, "left") * 2,
    }
    first = {"title": "Fresh context", "text": TEXT + " " + TEXT, "used": [PHRASE]}
    second = {"title": "New music", "text": (TEXT + " " + TEXT).replace(PHRASE, "left")}
    env.model.side_effect = [miss, first, second]
    response = course.act("generate")
    assert response["reading"]["title"] == "Fresh context"
    assert response["entries"] == [entry]
    assert course.act("generate")["reading"]["title"] == "New music"
    assert env.model.await_args.args[2]["expressions"] == []
    env.clock.now += DAY
    env.model.side_effect = [second, second]
    revision = course.meta["revision"]
    course.act("generate", status=422)
    assert course.get()["course"]["revision"] == revision


def test_due_words_rank_results_locally_and_pause_excludes_them(env, course):
    entry = course.lookup(env.model)
    match = course.act("import", title="Concert", text=TEXT)["reading"]
    unrelated = course.act("import", title="City", text="I want to sparely furnish the house.")
    hits = [
        {"url": URL, "title": "City", "snippet": unrelated["reading"]["text"]},
        {"url": URL + "b", "title": "Concert", "snippet": TEXT},
    ]
    env.search.return_value = hits
    search = dict(scope="culture", query="piano")
    assert course.post("/search", **search) == hits
    env.clock.now += 2 * DAY
    assert course.post("/search", **search) == hits[::-1]
    env.search.assert_awaited_with("culture", "piano")
    assert course.get()["articles"][0]["id"] == match["id"]
    course.act(
        "remembered", status=422, entry_id=entry["id"], article_id=unrelated["reading"]["id"]
    )
    course.act("pause", entry_id=entry["id"])
    assert course.post("/search", **search) == hits
    assert not course.get("/articles/" + match["id"])["matches"]
    course.act("resume", entry_id=entry["id"])
    assert course.post("/search", **search) == hits[::-1]


def test_writing_help_prompt_save_and_verified_use(env, course):
    course.act("help", status=422, question="  ")
    course.act("save", status=422, text="x" * 16001)
    env.model.return_value = {
        "answer": "可以说 with time to spare。",
        "phrase": PHRASE,
        "meaning": "剩余",
    }
    response = course.act("help", question="时间有余怎么说？")
    eid = response["entry_id"]
    assert not response["writings"] and response["entries"][0]["history"][0]["event"] == "help"
    env.clock.now += 2 * DAY
    env.model.return_value = {"topic": "Use the phrase to spare."}
    course.act("prompt", mode="translation", status=422)
    env.model.return_value = {"topic": "音乐会前还剩一点时间。"}
    revision = course.meta["revision"]
    topic = course.act("prompt", mode="translation")["topic"]
    assert course.meta["revision"] == revision and not course.get()["writings"]
    writing = {"topic": topic, "text": "We arrived with time to spare."}
    env.model.reset_mock()
    saved = course.act("save", **writing)
    env.model.assert_not_awaited()
    assert saved["entries"] == response["entries"] and not saved["writings"][0]["feedback"]
    env.model.return_value = {"answer": "表达自然。", "used": [eid, "unrelated"]}
    for sample in ({"text": "We arrived early."}, {**writing, "topic": PHRASE}):
        feedback = course.act("feedback", **sample)
        assert feedback["entries"] == response["entries"]
        assert not env.model.await_args.args[2]["candidates"]
    feedback = course.act("feedback", **writing)
    assert feedback["writings"][0]["feedback"] == "表达自然。"
    used = feedback["entries"][0]
    assert used["history"][-1]["event"] == "used" and used["stage"] == 1
    env.clock.now += 5 * DAY
    assert course.act("feedback", **writing)["entries"] == [used]
    course.act("remove_writing", writing_id=saved["writings"][0]["id"])
    assert saved["writings"][0] not in course.get()["writings"]
