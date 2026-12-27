"""Source-preserving article preparation. Never save a search snippet as a paper."""

from __future__ import annotations

import re
from urllib.parse import urlsplit

from deeptutor.learning import english_tutor
from deeptutor.learning.english_store import article_data, clean, words


def public_link(url):
    if not url:
        return ""
    try:
        parsed = urlsplit(url)
        if parsed.scheme in {"http", "https"} and parsed.hostname and parsed.username is None:
            return url
    except ValueError:
        pass
    raise ValueError("请填写完整的 HTTP 或 HTTPS 来源网址。")


def check_paper(scope, title, article):
    if scope not in ("beijing", "shanghai"):
        return ""
    from deeptutor.learning.english_sources import _CITIES, _PROVINCES, _YEAR, exam_eligible

    # Restrict evidence to the fetched title and heading. A later upload date or
    # an untrusted search result must not override an earlier actual exam.
    labels = [article["title"], *article["text"][:800].splitlines()[:12]]
    labels = [
        re.sub(r"\s+", "", s)[:180]
        for s in labels
        if re.search(r"高考|高三|[一二三四]模|春考|联考|统一考试|阶段测试|英语试卷|模拟", s)
    ]
    for label in labels:
        regions = set(_PROVINCES.findall(label))
        if regions and regions != {_CITIES[scope]}:
            raise ValueError("网页或卷首的试卷地区不一致，请核对原卷。")
        if _YEAR.search(label) and not exam_eligible(scope, _CITIES[scope] + label):
            raise ValueError("卷首的考试时间早于 2024 年 7 月，或未能确认考试时间。")
    verified = next((s for s in labels if exam_eligible(scope, s)), None)
    if not verified:
        raise ValueError("原文标题或卷首未能确认地区和考试时间。请核对原卷后粘贴选文。")
    return verified


def suggestions(source, response):
    """Apply small unambiguous, non-overlapping edits only. The rest stays verbatim."""
    edits = []
    proposed = response.get("edits")
    for edit in proposed[:30] if isinstance(proposed, list) else []:
        if not isinstance(edit, dict):
            continue
        before, after = edit.get("before"), edit.get("after")
        if (
            not isinstance(before, str)
            or not isinstance(after, str)
            or not before.strip()
            or not after.strip()
            or max(len(before), len(after)) > 140
            or abs(len(before) - len(after)) > 20
            or before == after
            or source.count(before) != 1
        ):
            continue
        start = source.index(before)
        end = start + len(before)
        if any(start < e["end"] and e["start"] < end for e in edits):
            continue
        edits.append(
            dict(
                start=start,
                end=end,
                before=before,
                after=after,
                reason=str(edit.get("reason") or "排版修正")[:180],
            )
        )
    text = source
    for e in sorted(edits, key=lambda v: v["start"], reverse=True):
        text = text[: e["start"]] + e["after"] + text[e["end"] :]
    return text, edits


def _boundary(text, bound):
    # PDF line breaks often come back as ordinary spaces. Match the original
    # character sequence with flexible whitespace, keeping its exact offsets.
    if not isinstance(bound, str) or not 12 <= len(bound.strip()) <= 240:
        return None
    pattern = r"\s+".join(re.escape(part) for part in bound.split())
    hits = re.finditer(pattern, text)
    first = next(hits, None)
    return first if next(hits, None) is None else None


async def proofread(course, text, title, target):
    result = await english_tutor.complete(
        course,
        """请从 source 中定位一篇完整连贯的英文阅读文章并校对。试卷有多篇时按 target 选择，未指定则优先选择首篇完整阅读。
只截取连续原文，去掉前后的题号、选项、题解和网页菜单。返回 start 和 end，分别逐字复制所选正文开头与结尾的
约 60 个字符以便定位（含空格和标点），不存在完整文章时均置空。评估是否截断、错页、混入选项、解析或 OCR 错误，
返回中文 note，标明需人工核对处。只做文本校对，不声称已查验试卷真伪。返回 edits 数组，逐项提供 before（完整的唯一
原串，带足以定位的上下文，不超过 140 字符）、after、reason（简短中文）。只修可靠的拼写、粘连、连字符和标点，
禁止改写观点、补写残缺内容、补答案或润色，存疑处仅提示。不要在 note 中列词或考点。""",
        {"title": title, "target": target, "source": text},
    )
    excerpt = text
    first, last = _boundary(text, result.get("start")), _boundary(text, result.get("end"))
    located = False
    if first and last and first.start() < last.start():
        begin, end = first.start(), last.end()
        if words(text[begin:end]) >= 30:
            excerpt = text[begin:end]
            located = True
    corrected, edits = suggestions(excerpt, result)
    note = clean(result.get("note"), 1600, "校对说明")
    if not located:
        note = "未能唯一定位完整选文，保留输入全文。请确认正文范围。" + note
    return dict(excerpt=excerpt, corrected=corrected, edits=edits, note=note)


def imported(store, course_id, cmd):
    text = clean(cmd["text"], 50000, "正文")
    if words(text) < 5:
        raise ValueError("请检查是否包含英文正文。")
    kind, note, url = "pasted", "自行导入", public_link(cmd["url"].strip())
    if cmd["proof_id"]:
        saved = store.preview(course_id, cmd["proof_id"])
        url = saved["url"] or url
        kind = ("original" if saved["url"] else "pasted") if text in saved["text"] else "edited"
        note = saved["note"]
        if saved["paper"]:
            note = "卷首信息仅供核对，未认证真伪。" + saved["paper"] + "　" + note
        if kind == "edited":
            note = "内容已修订。" + note
    return article_data(cmd["title"], text, kind, url=url, note=note)
