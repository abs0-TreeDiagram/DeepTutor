"""Workspace-local English paths. Article bodies are loaded one at a time."""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import re
import sqlite3
import time
import uuid

from deeptutor.services.path_service import get_path_service

DAY = 86400
INTERVALS = (2, 5, 12, 25, 50)
SAMPLES = (
    (
        "What Does a Copy Preserve?",
        """A painter sits down to copy a landscape. She has a photograph of the original, a clean sheet of paper and an afternoon to spare. There is one thing she cannot see in the photograph. In what order did the painter make the marks?

A thin line runs through a patch of mist. Did the brush run dry halfway across the paper, or did the artist lift it on purpose? The copyist tries both. The two lines look almost identical from across the room. Up close, one of them seems to move.

Imagine a museum that owns both the landscape and the copy. The first label might say who painted the hills, when and where. What should the second label say? It could list the differences. But it might also describe a discovery: by repeating a gesture, another painter has found a question that a photograph alone could never answer.

In a tradition where artists learn by copying earlier masters, a copy can become a work of art in its own right. A visitor who has just spent ten minutes comparing two small stretches of ink may already know why.""",
    ),
    (
        "The Last Line of a Proof",
        """Near the end of a seminar, a student raises her hand. She understands every calculation on the board. What she wants to know is how anyone thought of making the first substitution.

The speaker turns back to the board and writes down a much simpler problem. In one dimension, a picture suggests measuring the distance between two moving points. The substitution in the original proof is a way of keeping track of the same distance when there are too many dimensions to draw.

On the train home the student tries to reconstruct the proof. She can no longer remember the coefficients in the second line. She can, however, draw the picture. Within a few minutes she has worked out what the coefficients have to be.

The next morning she types up her notes. She puts the picture first and the original theorem last. In between, she leaves a little space for the failed attempts that made the substitution seem worth trying.""",
    ),
    (
        "When a Number Becomes a Target",
        """A university library wants to know whether its new study rooms are useful. It counts the number of reservations. In September the rooms are booked for half the available hours. By November almost every slot is taken.

A librarian notices something odd on her afternoon rounds. Several rooms are empty. Students have started booking a week in advance, just in case they need a quiet place to work. Cancelling a reservation takes four clicks. Keeping it costs nothing.

The library could make a missed booking expensive. It could also send students a message an hour before each session, with a button to release the room. The two policies might have much the same effect on the number of empty rooms. They would feel quite different to a student whose train had just been cancelled.

Before choosing a policy, the librarian changes the question in her report. How often does a student who needs a room actually find one?""",
    ),
)


class Conflict(Exception):
    """Another tab committed an update."""


def uid():
    return uuid.uuid4().hex


def dump(obj):
    return json.dumps(obj, ensure_ascii=False)


def words(text):
    return len(re.findall(r"[A-Za-z]+(?:['’-][a-zA-Z]+)*", text))


def clean(value: str, limit: int, label: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        raise ValueError(f"{label}不能为空，最多 {limit} 个字符。")
    return value.strip()


def matches(phrase: str, text: str):
    # Whole phrases only. Matching is a candidate for an encounter, never a grade.
    parts = re.split(r"\s+", phrase.strip().replace("’", "'"))
    pattern = r"\s+".join(re.escape(part) for part in parts)
    return re.search(r"(?<!\w)" + pattern + r"(?!\w)", text.replace("’", "'"), re.I)


def passage(text, phrase, context=""):
    # Context can disambiguate duplicate occurrences but must come from this article.
    segment = context if context and context in text and matches(phrase, context) else text
    pos = matches(phrase, segment)
    if not pos:
        raise ValueError("请在原文中选取连续的表达。")
    start = max(segment.rfind(c, 0, pos.start()) for c in (". ", "! ", "? ", "\n"))
    end = re.search(r"[.!?](?:\s|$)|\n", segment[pos.end() :])
    left = max(start + 1, pos.start() - 250)
    right = pos.end() + min(end.start() + 1 if end else 250, 250)
    return segment[left:right].strip()


def reading(article, entries):
    return {
        **article,
        "matches": [
            e["id"]
            for e in entries
            if not e["paused"]
            and matches(e["phrase"], article["text"])
            and any(h["article_id"] != article["id"] for h in e["history"])
        ],
    }


def article_data(title, text, kind, *, url="", note=""):
    return dict(
        id=uid(),
        title=clean(title, 180, "标题"),
        text=clean(text, 50000, "正文"),
        created_at=time.time(),
        kind=kind,
        word_count=words(text),
        messages=[],
        url=url,
        note=note,
    )


def summary(article):
    return {k: v for k, v in article.items() if k not in ("text", "messages")}


def _course_root():
    return get_path_service().get_workspace_dir() / "learning" / "english"


def navigation_rows():
    # An account with no English courses should not acquire a database on login.
    if not (_course_root() / "english.sqlite3").is_file():
        return []
    return [
        {key: course[key] for key in ("id", "title", "created_at", "updated_at") if key in course}
        for course in EnglishStore().list_courses()
        if not course["archived"]
    ]


class EnglishStore:
    def __init__(self, root: Path | None = None):
        self.root = root or _course_root()
        self.root.mkdir(exist_ok=True, parents=True)
        self.path = self.root / "english.sqlite3"
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS courses (
                    id TEXT PRIMARY KEY, meta TEXT NOT NULL, state TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS readings (
                    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                    id TEXT PRIMARY KEY, body TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS by_course ON readings(course_id);
                CREATE TABLE IF NOT EXISTS previews (
                    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                    id TEXT PRIMARY KEY, expires REAL NOT NULL, body TEXT NOT NULL
                );
            """)

    @contextmanager
    def connect(self):
        conn = sqlite3.connect(self.path, timeout=5)
        try:
            conn.execute("PRAGMA foreign_keys = ON")
            with conn:
                yield conn
        finally:
            conn.close()

    @staticmethod
    def _write(db, state):
        course = state["course"]
        course.update(
            term_count=len(state["entries"]),
            article_count=len(state["articles"]),
            revision=course["revision"] + 1,
            updated_at=time.time(),
        )
        db.execute(
            "UPDATE courses SET meta=?,state=? WHERE id=?",
            (dump(course), dump(state), course["id"]),
        )

    @staticmethod
    def _put(db, state, article):
        db.execute(
            "INSERT INTO readings(course_id,id,body) VALUES(?,?,?)",
            (state["course"]["id"], article["id"], dump(article)),
        )
        state["articles"].insert(0, summary(article))

    def create(self, title, interests, llm_selection):
        course = dict(
            id=uid(),
            created_at=time.time(),
            revision=0,
            title=clean(title, 100, "名称"),
            interests=interests.strip(),
            llm_selection=llm_selection,
            archived=False,
        )
        state = dict(course=course, entries=[], writings=[], articles=[])
        with self.connect() as db:
            db.execute("INSERT INTO courses VALUES(?,?,?)", (course["id"], "{}", "{}"))
            for name, text in reversed(SAMPLES):
                self._put(db, state, article_data(name, text, "sample", note="原创阅读示例"))
            self._write(db, state)
        return course

    def list_courses(self):
        with self.connect() as db:
            items = [json.loads(r[0]) for r in db.execute("SELECT meta FROM courses")]
        return sorted(items, key=lambda c: c["updated_at"], reverse=True)

    @staticmethod
    def _read(db, course_id, revision=None):
        row = db.execute("SELECT state FROM courses WHERE id=?", (course_id,)).fetchone()
        if row is None:
            raise KeyError(course_id)
        state = json.loads(row[0])
        if revision is not None and state["course"]["revision"] != revision:
            raise Conflict("另一处已更新这门课程。请刷新后再试。")
        return state

    def load(self, course_id, revision=None):
        with self.connect() as db:
            return self._read(db, course_id, revision)

    def article(self, course_id, article_id):
        with self.connect() as db:
            row = db.execute(
                "SELECT body FROM readings WHERE course_id=? AND id=?", (course_id, article_id)
            ).fetchone()
        if not row:
            raise KeyError(article_id)
        return json.loads(row[0])

    def recommend(self, state, due):
        if not due:
            return
        priorities = {}
        with self.connect() as db:
            # Read only prose, not past answers or notes. Never count a display as recall.
            for key, text in db.execute(
                "SELECT id,json_extract(body,'$.text') FROM readings WHERE course_id=? "
                "ORDER BY rowid DESC LIMIT 80",
                (state["course"]["id"],),
            ):
                priorities[key] = sum(
                    bool(matches(e["phrase"], text))
                    for e in due
                    if not any(h["article_id"] == key for h in e["history"])
                )
        state["articles"].sort(key=lambda a: priorities.get(a["id"], 0), reverse=True)

    def delete(self, course_id, revision):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self._read(db, course_id, revision)
            db.execute("DELETE FROM courses WHERE id=?", (course_id,))

    def commit(self, state, *, new=None, changed=None, remove="", proof_id=""):
        meta = state["course"]
        cid = meta["id"]
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            self._read(db, cid, meta["revision"])
            if new:
                self._put(db, state, new)
            if changed:
                db.execute(
                    "UPDATE readings SET body=? WHERE course_id=? AND id=?",
                    (dump(changed), cid, changed["id"]),
                )
            if remove:
                db.execute("DELETE FROM readings WHERE course_id=? AND id=?", (cid, remove))
            if proof_id:
                db.execute("DELETE FROM previews WHERE course_id=? AND id=?", (cid, proof_id))
            self._write(db, state)

    def preview(self, course_id, token):
        with self.connect() as db:
            row = db.execute(
                "SELECT body FROM previews WHERE course_id=? AND id=? AND expires>?",
                (course_id, token, time.time()),
            ).fetchone()
        if not row:
            raise ValueError("预览已过期，请重新获取原文。")
        return json.loads(row[0])

    def cache(self, course_id, preview):
        token = uid()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if self._read(db, course_id)["course"]["archived"]:
                raise ValueError("请先恢复课程。")
            db.execute("DELETE FROM previews WHERE expires<=?", (time.time(),))
            db.execute(
                "INSERT INTO previews VALUES(?,?,?,?)",
                (course_id, token, time.time() + DAY, dump(preview)),
            )
            db.execute(
                "DELETE FROM previews WHERE course_id=? AND id NOT IN "
                "(SELECT id FROM previews WHERE course_id=? ORDER BY expires DESC LIMIT 20)",
                (course_id, course_id),
            )
        return token
