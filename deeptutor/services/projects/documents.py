"""Portable workspace names and previews of versioned internal documents."""

from __future__ import annotations

from io import BytesIO
from pathlib import PurePath, PureWindowsPath
import re
from zipfile import ZipFile

MAX_BYTES = 32 * 1024 * 1024
MAX_TEXT = 1_000_000
TEXT = {
    ".txt",
    ".md",
    ".markdown",
    ".tex",
    ".csv",
    ".tsv",
    ".json",
    ".py",
    ".js",
    ".ts",
    ".yaml",
    ".yml",
    ".html",
    ".css",
    ".xml",
    ".log",
    ".rst",
    ".cpp",
    ".c",
}


def display_name(value: str) -> str:
    value = value.strip()
    if (
        not value
        or len(value) > 150
        or re.search(r'[\\/:*?"<>|\x00-\x1f]', value)
        or value in {".", ".."}
    ):
        raise ValueError("请使用不含路径的文件名，长度不超过 150 字。")
    return value


def relative_name(value: str) -> str:
    """Only accept canonical slash-separated paths on every host."""
    if not value or len(value) > 500:
        raise ValueError("项目内的相对路径长度须为 1 到 500 字。")
    for part in value.split("/"):
        if (
            display_name(part) != part
            or part.endswith(".")
            or part.casefold() == ".deeptutor"
            or PureWindowsPath(part).is_reserved()
        ):
            raise ValueError("请使用有效的文件名，并用 / 分隔各层目录。")
    return value


def _office_text(data: bytes, slides: bool) -> str:
    from defusedxml.ElementTree import fromstring

    with ZipFile(BytesIO(data)) as archive:
        names = (
            sorted(
                (n for n in archive.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                key=lambda n: int(re.search(r"\d+", n)[0]),
            )
            if slides
            else ["word/document.xml"]
        )
        if len(names) > 2000 or sum(archive.getinfo(n).file_size for n in names) > MAX_BYTES:
            raise ValueError
        parts = []
        for i, name in enumerate(names, 1):
            if slides:
                parts.append(f"\n第 {i} 页\n")
            root = fromstring(archive.read(name))
            for para in root.iter():
                if para.tag.endswith("}p"):
                    parts.append("".join(t.text or "" for t in para.iter() if t.tag.endswith("}t")))
        return "\n".join(parts)


def inspect_copy(name: str, data: bytes) -> tuple[str, bool]:
    if len(data) > MAX_BYTES:
        raise ValueError("文件大小不得超过 32 MB。")
    suffix = PurePath(name).suffix.lower()
    if suffix in TEXT or not suffix:
        try:
            content = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            return "", False
        if "\x00" in content:
            return "", False
        return content[:MAX_TEXT], len(content) <= MAX_TEXT
    try:
        if suffix == ".pdf":
            import pymupdf

            with pymupdf.open(stream=data, filetype="pdf") as pdf:
                parts, chars = [], 0
                for page in pdf:
                    text = page.get_text()
                    if text.strip():
                        parts.append(f"\n第 {page.number + 1} 页\n{text}")
                        chars += len(text)
                    if chars >= MAX_TEXT or page.number >= 1000:
                        break
                return "\n".join(parts)[:MAX_TEXT], False
        if suffix in {".docx", ".pptx"}:
            return _office_text(data, suffix == ".pptx")[:MAX_TEXT], False
    except Exception:
        # Unsupported/encrypted files remain exportable but unavailable to the model.
        pass
    return "", False
