"""Online English reading. Search hits are leads, never proof of a paper's origin."""

from __future__ import annotations

import asyncio
from io import BytesIO
from ipaddress import ip_address
import re
import socket
from urllib.parse import urljoin

import aiohttp
from yarl import URL

from deeptutor.services.net_policy import normalize_addr
from deeptutor.services.search import web_search
from deeptutor.tools.web_fetch import (
    DEFAULT_MAX_CHARS,
    DEFAULT_USER_AGENT,
    MAX_REDIRECTS,
    MAX_RESPONSE_BYTES,
    _detect_encoding,
    _extract_readable,
)

_CITIES = {"beijing": "北京", "shanghai": "上海"}
_SUBJECTS = {
    "culture": "Chinese culture and society in China",
    "science": "science feature article research",
    "general": "English feature article",
}
_PROVINCES = re.compile(
    "北京|上海|天津|重庆|广东|江苏|浙江|山东|河南|河北|云南|辽宁|黑龙江|湖南|安徽|新疆|"
    "江西|湖北|广西|甘肃|山西|内蒙古|陕西|吉林|福建|贵州|青海|西藏|四川|宁夏|海南|全国卷"
)
_YEAR = re.compile(r"(?<!\d)(20\d\d)(?!\d)")
_MONTH_2024 = re.compile(r"2024(?:年|[-./])(1[0-2]|0?[1-9])(?!\d)")
_MOCK = re.compile(r"模拟|[一二三四]模|月考|联考|期[中末]|阶段|调研|适应性|高三")
_UNSAFE = "请使用公开网站的 HTTP 或 HTTPS 文章链接。"
_NO_TEXT = "未找到足够的英文正文。扫描件、登录页或仅含下载按钮的页面请改用粘贴原文。"
_TRUNCATED = "\n\n[正文过长，以下内容已截断，请对照原文。]"


class _ArticleError(ValueError):
    """Only expose messages authored for the learner, never parser or URL details."""


def exam_eligible(scope: str, text: str) -> bool:
    """Check exam title/provenance, never dates from the article or upload metadata."""
    if scope not in _CITIES:
        return True
    title = re.sub(r"\s+", "", text)
    if set(_PROVINCES.findall(title)) != {_CITIES[scope]} or "中考" in title:
        return False
    years = [int(value) for value in _YEAR.findall(title)]
    if not years or min(years) < 2024:
        return False
    if min(years) >= 2025:
        return True
    # In particular a later publication date cannot rescue the 2024 June paper.
    if re.search(r"春考|春季高考|真题|高考原卷", title) or not _MOCK.search(title):
        return False
    months = [int(month) for month in _MONTH_2024.findall(title)]
    return bool(months) and min(months) >= 7


def _article_url(raw: str) -> URL:
    # Domain names only. aiohttp can bypass the resolver entirely for literal IPs.
    try:
        url = URL(raw.strip())
        host = (url.raw_host or "").rstrip(".").lower()
        if (
            url.scheme in {"https", "http"}
            and url.raw_user is None
            and url.raw_password is None
            and url.is_default_port()
            and re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*", host)
            and not host.endswith((".localhost", ".local", ".internal", ".lan", ".home.arpa"))
            and not re.search(r"[\\\x00-\x1f\x7f]", raw)
            and len(raw) <= 4096
        ):
            return url.with_fragment(None)
    except (ValueError, UnicodeError):
        pass
    raise _ArticleError(_UNSAFE)


class _PublicResolver(aiohttp.ThreadedResolver):
    """Validate the actual addresses used for the socket, avoiding a second lookup."""

    async def resolve(self, host: str, port: int = 0, family: int = socket.AF_INET):
        rows = await super().resolve(host, port, family)
        for row in rows:
            address = normalize_addr(ip_address(row["host"]))
            if (
                not address.is_global
                or address.is_multicast
                or address.is_reserved
                or getattr(address, "sixtofour", None) is not None
            ):
                raise _ArticleError(_UNSAFE)
        return rows


def _query_for(scope: str, query: str) -> str:
    keywords = " ".join(query.split())[:200]
    if scope in _CITIES:
        terms = keywords or "高考真题 OR 高三模拟卷"
        return f"{_CITIES[scope]} 英语 阅读理解 ({terms}) after:2024-06-30"
    if scope not in _SUBJECTS:
        raise ValueError("请选择可用的文章来源。")
    return f"{_SUBJECTS[scope]} {keywords}".strip()


async def search_articles(scope: str, query: str, limit: int = 8) -> list[dict]:
    """Use DeepTutor's search profiles, filtering and credential-free provider."""
    terms = _query_for(scope, query)
    if limit <= 0:
        return []
    try:
        async with asyncio.timeout(25):
            result = await asyncio.to_thread(web_search, terms, max_results=10, timeout=15)
            if result.get("error_code") == "search_provider_not_configured":
                result = await asyncio.to_thread(
                    web_search, terms, provider="duckduckgo", max_results=10, timeout=15
                )
    except Exception as exc:
        raise ValueError("在线检索暂不可用。请检查搜索设置或直接输入原文网址。") from exc
    if result.get("error_code"):
        raise ValueError("在线搜索未启用。请检查搜索设置或直接输入原文网址。")
    candidates = {}
    for row in (result.get("search_results") or []) + (result.get("citations") or []):
        if not isinstance(row, dict):
            continue
        try:
            url = str(_article_url(str(row.get("url") or "")))
        except ValueError:
            continue
        title = " ".join(str(row.get("title") or "").split())[:180]
        snippet = " ".join(str(row.get("snippet") or "").split())[:450]
        if scope in _CITIES:
            # A conflicting year in the title must never be overridden by a snippet.
            source = title if _YEAR.search(title) else f"{title} {snippet}"
            if not exam_eligible(scope, source) or not re.search(
                r"高考|高三|[一二三四]模|春考", title + snippet
            ):
                continue
        candidates.setdefault(url, {"title": title or url[:180], "url": url, "snippet": snippet})
        if len(candidates) >= limit:
            break
    return list(candidates.values())


async def _download(url: URL) -> tuple[str, str, bytes]:
    # Do not forward cookies or proxy credentials, decode compressed payloads or
    # let the client follow redirects before validating the next destination.
    connector = aiohttp.TCPConnector(resolver=_PublicResolver(), use_dns_cache=False)
    async with aiohttp.ClientSession(
        connector=connector,
        cookie_jar=aiohttp.DummyCookieJar(),
        trust_env=False,
        auto_decompress=False,
        headers={"User-Agent": DEFAULT_USER_AGENT, "Accept-Encoding": "identity"},
        timeout=aiohttp.ClientTimeout(total=16, sock_connect=6),
    ) as client:
        for _ in range(MAX_REDIRECTS + 1):
            async with client.get(url, allow_redirects=False) as response:
                if response.status in (301, 302, 303, 307, 308):
                    dest = response.headers.get("Location")
                    if not dest:
                        break
                    url = _article_url(urljoin(str(url), dest))
                    continue
                if response.status != 200:
                    raise _ArticleError(
                        f"来源网站返回 HTTP {response.status}，请换用其他网址或粘贴原文。"
                    )
                if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                    raise _ArticleError("来源网站仅提供压缩数据，请粘贴原文。")
                body = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    if len(body) + len(chunk) > MAX_RESPONSE_BYTES:
                        raise _ArticleError("原文超过 4 MB，请粘贴需要阅读的部分。")
                    body.extend(chunk)
                return str(url), response.headers.get("Content-Type", ""), bytes(body)
    raise _ArticleError("来源网站多次跳转，请输入最终文章的链接。")


def _pdf_text(data: bytes) -> tuple[str, str]:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise _ArticleError("当前环境未安装 pypdf，请直接粘贴 PDF 中的原文。") from exc
    reader = PdfReader(BytesIO(data))
    if reader.is_encrypted or len(reader.pages) > 80:
        raise _ArticleError("PDF 已加密或超过 80 页，请粘贴所选段落。")
    parts = []
    size = 0
    for page in reader.pages:
        part = page.extract_text() or ""
        parts.append(part)
        size += len(part)
        if size > DEFAULT_MAX_CHARS:
            break
    return (reader.metadata.title if reader.metadata else "") or "", "\n\n".join(parts)


def _extract(url: str, content_type: str, data: bytes) -> dict:
    media = content_type.partition(";")[0].lower().strip()
    if data.startswith(b"%PDF-"):
        title, text = _pdf_text(data)
    elif media in {"text/html", "application/xhtml+xml", "text/plain", ""}:
        decoded = data.decode(_detect_encoding(data, content_type), errors="replace")
        title, text = _extract_readable(decoded, base_url=url)
        # Keep the prose, never the images, annotation links or tracking URLs.
        text = re.sub(r"!\[[^\[\]\n]*\]\([^\n)]*\)", "", text)
        text = re.sub(r"\[([^\[\]\n]+)\]\([^\n)]*\)", r"\1", text)
        text = re.sub(r"(?m)^#{1,6} ", "", text).strip()
        if title and text.partition("\n")[0].strip() == title:
            text = text.partition("\n")[2]
    else:
        raise _ArticleError("目前支持英文网页、纯文本和可提取文字的 PDF。")
    text = text.replace("\x00", "").strip()
    if len(text) > DEFAULT_MAX_CHARS:
        text = text[: DEFAULT_MAX_CHARS - len(_TRUNCATED)].rstrip() + _TRUNCATED
    if len(re.findall(r"[a-zA-Z]{2,}", text)) < 24:
        raise _ArticleError(_NO_TEXT)
    if not title:
        title = text.splitlines()[0][:120]
    return {"title": " ".join(title.split())[:180], "url": url, "text": text}


async def fetch_article(url: str) -> dict:
    target = _article_url(url)
    try:
        async with asyncio.timeout(25):
            final_url, content_type, data = await _download(target)
            return await asyncio.to_thread(_extract, final_url, content_type, data)
    except _ArticleError:
        raise
    except Exception as exc:
        raise ValueError("无法读取来源。请检查文章链接，或在浏览器中复制并粘贴原文。") from exc
