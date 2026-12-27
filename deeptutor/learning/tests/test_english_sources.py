"""Offline regression tests for source selection and the public-only reader."""

from contextlib import asynccontextmanager
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import aiohttp
import pytest

from deeptutor.learning import english_sources as sources

ARTICLE = "https://reading.example/article"
PROSE = (
    "A group of students made an interesting discovery while looking for a simpler "
    "proof. Their argument has since inspired a number of new research projects "
    "in universities around the world."
)


@pytest.mark.parametrize(
    "city,title,allowed",
    [
        ("beijing", "2023 年北京高考英语真题", False),
        ("beijing", "北京2024年高三模拟卷", False),
        ("beijing", "北京 2024 年 6 月 月考英语", False),
        ("beijing", "北京 2024 年 7 月 高三英语模拟", True),
        ("beijing", "北京 2024 年 9 月 发布的 2024 高考真题", False),
        ("beijing", "北京 2024-2025 学年高三英语", False),
        ("beijing", "北京 2025 年高考英语真题", True),
        ("shanghai", "2024 上海春考英语试卷", False),
        ("shanghai", "2024-10 上海高三月考", True),
        ("shanghai", "上海 2025 年高考英语春考", True),
        ("shanghai", "北京 2025 年高考英语", False),
        ("shanghai", "上海名师讲解 2025 年浙江英语高考", False),
        ("shanghai", "2025年高考英语全国卷", False),
        ("shanghai", "上海2025年中考英语", False),
        ("general", "Reading in 2020", True),
    ],
)
def test_exam_provenance(city, title, allowed):
    assert sources.exam_eligible(city, title) is allowed


@pytest.mark.asyncio
async def test_search_limits_dates_and_does_not_use_synthesized_answers(monkeypatch):
    good = {"title": "2025年北京英语高考", "url": ARTICLE, "snippet": "短文"}
    fake = Mock(
        return_value={
            "answer": "This is a model's answer",
            "search_results": [
                {"title": "北京2024年高考英语", "url": ARTICLE, "snippet": "2025 更新"},
                {"title": "上海2025年高考", "url": ARTICLE},
                {"title": good["title"], "url": "http://localhost/secret"},
                dict(good, url=ARTICLE + "#page=1"),
            ],
            "citations": [good, dict(good, url=ARTICLE + "2"), dict(good, url=ARTICLE + "3")],
        }
    )
    monkeypatch.setattr(sources, "web_search", fake)
    hits = await sources.search_articles("beijing", "一模", limit=2)
    assert hits == [good, dict(good, url=ARTICLE + "2")]
    query = fake.call_args.args[0]
    assert "北京" in query and "一模" in query and "after:2024-06-30" in query


@pytest.mark.asyncio
async def test_unconfigured_can_use_free_provider_but_disabled_cannot(monkeypatch):
    fake = Mock(
        side_effect=[
            {"error_code": "search_provider_not_configured"},
            {"search_results": [{"title": "Science", "url": ARTICLE}]},
            {"error_code": "web_search_disabled"},
        ]
    )
    monkeypatch.setattr(sources, "web_search", fake)
    assert (await sources.search_articles("science", ""))[0]["title"] == "Science"
    assert fake.call_args.kwargs["provider"] == "duckduckgo"
    with pytest.raises(ValueError, match="未启用"):
        await sources.search_articles("culture", "painting")
    assert fake.call_count == 3


@pytest.mark.parametrize(
    "url",
    [
        "file:///document.pdf",
        "javascript:alert(1)",
        "http://localhost",
        "https://local.lan",
        "http://user:token@reading.example/path",
        "http://127.0.0.1/",
        "http://2130706433",
        "https://[::1]",
        "http://reading.example:9999",
        "http://127.1",
    ],
)
@pytest.mark.asyncio
async def test_reject_untrusted_url_before_download(url, monkeypatch):
    fetch = AsyncMock()
    monkeypatch.setattr(sources, "_download", fetch)
    with pytest.raises(ValueError, match="公开网站"):
        await sources.fetch_article(url)
    fetch.assert_not_called()


@pytest.mark.parametrize(
    "private", ["127.0.0.1", "10.10.1.9", "169.254.169.254", "::ffff:192.168.1.1"]
)
@pytest.mark.asyncio
async def test_mixed_dns_answers_blocked_at_connection_time(monkeypatch, private):
    rows = [{"host": "8.8.8.8"}, {"host": private}]
    monkeypatch.setattr(aiohttp.ThreadedResolver, "resolve", AsyncMock(return_value=rows))
    with pytest.raises(ValueError, match="公开网站"):
        await sources._PublicResolver().resolve("reading.example", 443)


def mock_web(monkeypatch, *requests):
    """Stub every request so no live web traffic or profile access is necessary."""
    expected = iter(requests)
    calls = []

    @asynccontextmanager
    async def fake_get(session, url, *, allow_redirects):
        assert not allow_redirects
        assert isinstance(session.cookie_jar, aiohttp.DummyCookieJar)
        calls.append(str(url))
        status, headers, data = next(expected)

        async def iter_chunked(size):
            for pos in range(0, len(data), size):
                yield data[pos : pos + size]

        yield SimpleNamespace(
            status=status, headers=headers, content=SimpleNamespace(iter_chunked=iter_chunked)
        )

    monkeypatch.setattr(aiohttp.ClientSession, "get", fake_get)
    return calls


@pytest.mark.asyncio
async def test_redirects_revalidated(monkeypatch):
    calls = mock_web(monkeypatch, (302, {"Location": "http://127.0.0.1/private"}, b""))
    with pytest.raises(ValueError, match="公开网站"):
        await sources.fetch_article(ARTICLE)
    assert calls == [ARTICLE]


@pytest.mark.asyncio
async def test_final_url_and_chinese_encoding_with_article_cleanup(monkeypatch):
    raw = (
        "<html><head><title>北京模拟</title></head><body><nav>Header</nav>"
        f"<article><p>{PROSE}</p><script>bad()</script></article></body></html>"
    )
    calls = mock_web(
        monkeypatch,
        (302, {"Location": "./paper"}, b""),
        (200, {"Content-Type": "text/html; charset=gb2312"}, raw.encode("gb18030")),
    )
    result = await sources.fetch_article(ARTICLE)
    assert result == {"title": "北京模拟", "url": "https://reading.example/paper", "text": PROSE}
    assert calls == [ARTICLE, result["url"]]


@pytest.mark.asyncio
async def test_response_limits(monkeypatch):
    mock_web(monkeypatch, (200, {}, b"x" * (sources.MAX_RESPONSE_BYTES + 1)))
    with pytest.raises(ValueError, match="4 MB"):
        await sources.fetch_article(ARTICLE)
    mock_web(monkeypatch, (200, {"Content-Encoding": "gzip"}, b""))
    with pytest.raises(ValueError, match="压缩"):
        await sources.fetch_article(ARTICLE)
    mock_web(monkeypatch, (200, {}, b"Not enough text"))
    with pytest.raises(ValueError, match="英文正文"):
        await sources.fetch_article(ARTICLE)
    mock_web(monkeypatch, (200, {"Content-Type": "text/plain"}, (PROSE * 500).encode()))
    result = await sources.fetch_article(ARTICLE)
    assert len(result["text"]) <= 50000 and "截断" in result["text"]


@pytest.mark.asyncio
async def test_extract_pdf_with_text(monkeypatch):
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    buf = BytesIO()
    writer = PdfWriter()
    writer.add_metadata({"/Title": "English paper"})
    page = writer.add_blank_page(width=600, height=800)
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/Font"): DictionaryObject(
                {
                    NameObject("/F1"): DictionaryObject(
                        {
                            NameObject("/Type"): NameObject("/Font"),
                            NameObject("/Subtype"): NameObject("/Type1"),
                            NameObject("/BaseFont"): NameObject("/Helvetica"),
                        }
                    ),
                }
            ),
        }
    )
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 10 Tf 25 720 Td ({PROSE}) Tj ET".encode())
    page[NameObject("/Contents")] = stream
    writer.write(buf)
    mock_web(monkeypatch, (200, {"Content-Type": "application/pdf"}, buf.getvalue()))
    result = await sources.fetch_article(ARTICLE)
    assert result["title"] == "English paper" and PROSE in result["text"]
