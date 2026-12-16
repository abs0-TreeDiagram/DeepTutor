"""Exchange a selection of original PDFs and their completed MinerU results.

No running service, credentials, embedding model or network access is needed.
Requires Python 3.11+ and pypdf from the DeepTutor environment.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from contextlib import ExitStack
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import tempfile
from typing import BinaryIO
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

from pypdf import PdfReader

MIB = 1024 * 1024
_LIMITS = {
    "source.pdf": 512 * MIB,
    "pages.jsonl": 96 * MIB,
    "blocks.jsonl": 96 * MIB,
    "full.md": 96 * MIB,
    "mineru.json": 4096,
}
_IMAGE = re.compile(r"images/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\.(?i:png|jpe?g|webp|gif|bmp)")
_SIG = re.compile(r"[a-f0-9]{16}")
_SHA = re.compile(r"[a-f0-9]{64}")
_SKIP = {"header", "footer", "page_header", "page_footer", "page_number"}
_TEXT = (
    "text", "content", "table_body", "image_caption", "image_footnote",
    "table_caption", "table_footnote", "list_items", "code_body", "code_caption", "chart_caption",
)


def _check(ok: object, why: str) -> None:
    if not ok:
        raise ValueError(why)


def _json(data: object) -> bytes:
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def _reserved(name: str) -> bool:
    return bool(re.fullmatch(r"(?i:con|aux|prn|nul|com[0-9]|lpt[0-9])", name.split(".")[0]))


def _path_limit(name: str) -> int:
    if _IMAGE.fullmatch(name):
        _check(not _reserved(Path(name).name), "图片使用了保留的设备文件名。")
        return 32 * MIB
    _check(name in _LIMITS, "教材包中有未知的文件名。")
    return _LIMITS[name]


def _bounded(path: Path, limit: int) -> bytes:
    _check(0 < path.stat().st_size <= limit, f"文件为空或过大。{path.name}")
    return path.read_bytes()


def _stream(source: BinaryIO, target: BinaryIO | None, limit: int) -> str:
    h = hashlib.sha256()
    while block := source.read(MIB):
        limit -= len(block)
        _check(limit >= 0, "教材包超出大小限制。")
        h.update(block)
        if target:
            target.write(block)
    return h.hexdigest()


def _digest(file: Path) -> str:
    with file.open("rb") as stream:
        return _stream(stream, None, _LIMITS["source.pdf"])


def _pages(pdf: Path) -> int:
    with pdf.open("rb") as f:
        doc = PdfReader(f)
        _check(not doc.is_encrypted, f"请先解密 {pdf.name}。")
        n = len(doc.pages)
        _check(1 <= n <= 10_000, f"请检查 {pdf.name} 的页数。")
        return n


def _sources(sources: list[Path]) -> list[Path]:
    result = []
    for item in map(Path, sources):
        if item.is_file():
            _check(item.suffix.lower() == ".pdf", "仅支持 PDF。")
            result.append(item.resolve())
            continue
        raw = item if item.name == "raw" else item / "raw"
        _check(raw.is_dir(), f"请选择 PDF、知识库目录或 raw 目录。{item.name}")
        for p in sorted(raw.rglob("*")):
            if p.suffix.lower() == ".pdf" and p.is_file():
                _check(p.resolve().is_relative_to(raw.resolve()), "知识库中有指向外部的文件。")
                result.append(p.resolve())
    _check(result, "没有找到 PDF。")
    return result


def _catalog_signature(kb: Path, source: Path, digest: str, pages: int) -> str | None:
    key = source.relative_to(kb / "raw").as_posix()
    signatures = set()
    for pattern in ("version-*/source_pages.json", "llamaindex_storage/source_pages.json",
                    "index_versions/*/llamaindex_storage/source_pages.json"):
        for catalog in kb.glob(pattern):
            _check(catalog.resolve().is_relative_to(kb), "页码清单路径越界。")
            data = json.loads(_bounded(catalog, 96 * MIB))
            matches = [
                row for row in data.get("pages", [])
                if row.get("document_key") == key and row.get("source_digest") == digest
            ]
            if not matches:
                continue
            _check({p.get("page_index") for p in matches} == set(range(pages)), "页码清单不完整。")
            signatures.update(row["parser_signature"] for row in matches if row.get("parser_signature"))
    _check(len(signatures) <= 1, f"{source.name} 使用了多份解析结果，请指定 --signature。")
    return next(iter(signatures), None)


def _find_parse(
    source: Path, digest: str, pages: int, cache: Path | None, signature: str | None,
) -> tuple[Path, str]:
    raw = next((p for p in source.parents if p.name == "raw" and p.parent.parent.name == "knowledge_bases"), None)
    if raw is not None and signature is None:
        signature = _catalog_signature(raw.parent, source, digest, pages)
    if cache is None:
        _check(raw is not None, "无法定位 parse_cache，请用 --cache 指定目录。")
        cache = raw.parent.parent.parent / "parse_cache"
    cache = Path(cache).resolve()
    folder = cache / digest[:2] / digest[:16]
    candidates = []
    for manifest in folder.glob("*/manifest.json"):
        sig = manifest.parent.name
        if not _SIG.fullmatch(sig) or (signature and signature != sig):
            continue
        _check(manifest.resolve().is_relative_to(cache), "缓存清单路径越界。")
        meta = json.loads(_bounded(manifest, MIB))
        if (meta.get("engine") == "mineru" and meta.get("source_hash") == digest[:16]
                and meta.get("signature") == sig and meta.get("created_at")):
            candidates.append((manifest.parent, sig))
    _check(candidates, f"未找到 {source.name} 对应的完整 MinerU 缓存，请检查原文件、缓存目录或解析配置。")
    _check(len(candidates) == 1, f"{source.name} 有多个解析版本，请指定 --signature。")
    base, sig = candidates[0]
    lists = [p for p in base.rglob("*_content_list.json") if p.is_file()]
    _check(len(lists) == 1, f"{source.name} 缺少唯一的带页码内容清单。")
    _check(lists[0].resolve().is_relative_to(base.resolve()), "解析文件路径越界。")
    return lists[0], sig


def _strings(value):
    if isinstance(value, str) and value.strip():
        yield value.strip()
    if isinstance(value, list):
        for child in value:
            yield from _strings(child)


def _locations(node, n: int):
    if isinstance(node, dict):
        for key, child in node.items():
            if key in ("img_path", "image_path") and child:
                _check(isinstance(child, str), "图片路径无效。")
                path = child.removeprefix("./")
                _check(_IMAGE.fullmatch(path), "教材中存在不支持的图片路径。")
                node[key] = path
                yield path
            elif key in ("page_idx", "page_index"):
                _check(type(child) is int and 0 <= child < n, "解析页码超出 PDF 范围。")
            else:
                yield from _locations(child, n)
    if isinstance(node, list):
        for child in node:
            yield from _locations(child, n)


def _materials(source: Path, content: Path, sig: str, n: int):
    base = content.parent.resolve()
    blocks = json.loads(_bounded(content, _LIMITS["blocks.jsonl"]))
    _check(isinstance(blocks, list) and blocks, f"{source.name} 缺少解析结果。")
    images = {}
    texts, refs = defaultdict(list), defaultdict(list)
    for block in blocks:
        _check(isinstance(block, dict), "解析内容格式无效。")
        index = block.get("page_idx", block.get("page_index"))
        _check(type(index) is int and 0 <= index < n, f"{source.name} 的解析结果缺少有效页码。")
        for path in _locations(block, n):
            refs[index].append(path)
            images[path] = base / path
        if block.get("type") not in _SKIP:
            pieces = dict.fromkeys(t for k in _TEXT for t in _strings(block.get(k)))
            if pieces:
                texts[index].append("\n".join(pieces))
    _check(texts or images, f"{source.name} 没有可定位的内容。")
    md_files = sorted(base.glob("*.md"))
    _check(len(md_files) == 1 and md_files[0].resolve().is_relative_to(base), "缓存中缺少唯一的 Markdown。")
    for path in (base / "images").glob("*"):
        if path.is_file() and _IMAGE.fullmatch("images/" + path.name):
            images["images/" + path.name] = path
    for path in images.values():
        _check(path.is_file() and path.resolve().is_relative_to(base), f"教材插图缺失或路径越界。{path.name}")
    yield "source.pdf", source
    yield "mineru.json", _json({"signature": sig})
    yield "full.md", md_files[0]
    yield "blocks.jsonl", b"".join(_json(block) + b"\n" for block in blocks)
    rows = io.BytesIO()
    for index in range(n):
        row = {"page": index + 1, "text": "\n\n".join(texts[index]), "images": list(dict.fromkeys(refs[index]))}
        line = _json(row)
        _check(len(line) <= 2 * MIB, "单页内容太长，请检查解析结果。")
        rows.write(line + b"\n")
    yield "pages.jsonl", rows.getvalue()
    yield from sorted(images.items())


def export_pack(sources: list[Path], output: Path, cache: Path | None = None, signature: str | None = None) -> int:
    """Stream selected, complete books to a new archive. Existing files are never replaced."""
    pdfs = _sources(sources)
    output = Path(output)
    _check(signature is None or _SIG.fullmatch(signature), "解析配置编号应为 16 位小写十六进制数。")
    records = {}
    total = 0
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".dtkb-") as scratch:
        staged = Path(scratch) / "output.zip"
        with ZipFile(staged, "w", ZIP_DEFLATED, compresslevel=3) as archive:
            for source in pdfs:
                digest = _digest(source)
                if digest in records:
                    continue
                n = _pages(source)
                content, sig = _find_parse(source, digest, n, cache, signature)
                hashes = {}
                for name, data in _materials(source, content, sig, n):
                    limit = _path_limit(name)
                    size = len(data) if isinstance(data, bytes) else data.stat().st_size
                    total += size
                    _check(0 < size <= limit and total <= 2048 * MIB, f"{source.name} 过大或存在空文件。")
                    with (io.BytesIO(data) if isinstance(data, bytes) else data.open("rb")) as src:
                        with archive.open(f"{digest}/{name}", "w") as dest:
                            hashes[name] = _stream(src, dest, limit)
                _check(hashes["source.pdf"] == digest, "导出期间 PDF 已改变，请重试。")
                records[digest] = {"id": digest, "title": source.stem, "pages": n, "files": hashes}
                _check(len(records) <= 100 and len(archive.filelist) < 20_000, "请分批导出教材。")
            manifest = _json({"format": "dtkb", "version": 1, "books": list(records.values())})
            _check(len(manifest) <= 5 * MIB, "清单过大，请分批导出。")
            archive.writestr("manifest.json", manifest)
        if output.exists():
            raise FileExistsError(f"请选择尚不存在的输出文件。{output.name}")
        staged.rename(output)
    return len(records)


def _unpack(pack: Path, root: Path) -> list[tuple[Path, dict]]:
    with ZipFile(pack) as archive:
        names = archive.namelist()
        _check(len(names) <= 20_000 and len(set(names)) == len(names), "教材包中的文件重复或过多。")
        _check("manifest.json" in names and archive.getinfo("manifest.json").file_size <= 5 * MIB, "清单无效。")
        manifest = json.loads(archive.read("manifest.json"))
        _check(manifest.get("format") == "dtkb" and manifest.get("version") == 1, "教材包版本不受支持。")
        books = manifest["books"]
        _check(isinstance(books, list) and 1 <= len(books) <= 100, "教材数量超出限制。")
        remaining = set(names) - {"manifest.json"}
        budget = 2048 * MIB
        verified = []
        for row in books:
            identifier = row["id"]
            _check(_SHA.fullmatch(identifier) and row["files"].get("source.pdf") == identifier, "原文件校验值无效。")
            dest = root / identifier
            dest.mkdir()
            for name, expected in row["files"].items():
                limit = _path_limit(name)
                key = f"{identifier}/{name}"
                _check(key in remaining, "清单中的文件缺失。")
                remaining.remove(key)
                size = archive.getinfo(key).file_size
                budget -= size
                _check(0 < size <= limit and budget >= 0, "文件大小超出限制。")
                target = dest / name
                target.parent.mkdir(exist_ok=True)
                with archive.open(key) as src, target.open("xb") as out:
                    actual = _stream(src, out, limit)
                _check(actual == expected, f"文件校验失败。{name}")
            n = _pages(dest / "source.pdf")
            _check(row["pages"] == n, "原文页数不符。")
            with (dest / "pages.jsonl").open("rb") as f:
                for i in range(n):
                    line = f.readline(2 * MIB + 2)
                    _check(0 < len(line) <= 2 * MIB + 1, "页码文件损坏。")
                    page = json.loads(line)
                    _check(page["page"] == i + 1 and isinstance(page["text"], str), "页码不连续。")
                    for path in page.get("images", []):
                        _check(_IMAGE.fullmatch(path) and (dest / path).is_file(), "教材插图缺失。")
                _check(not f.read(1), "页码文件超出原文页数。")
            title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(row["title"])).strip(" .")[:80] or "book"
            if _reserved(title):
                title = "_" + title
            pdf = dest / (title + ".pdf")
            if pdf.name.lower() != "source.pdf":
                (dest / "source.pdf").rename(pdf)
            else:
                pdf = dest / "source.pdf"
            verified.append((pdf, row))
        _check(not remaining, "清单中有未登记文件。")
        return verified


def unpack_pack(pack: Path, target: Path) -> list[Path]:
    """Validate a dtkb, extracting each original PDF and its analysis to an unused directory."""
    return _receive(Path(pack), Path(target), None, None)


def _mobile_signature(model: str) -> str:
    # Same cache identity as MinerUParser.signature(). No settings or application imports.
    _check(model in ("pipeline", "vlm"), "解析模型不受支持。")
    options = {
        "mode": "cloud", "model_version": model, "language": "auto",
        "enable_formula": True, "enable_table": True, "is_ocr": False,
        "segmentation": "source-pages-v1", "max_pages_per_part": 180,
    }
    params = sorted((name, str(v)) for name, v in options.items())
    data = {"engine": "mineru", "engine_version": "cloud:https://mineru.net", "params": params}
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def _prepare_parse(pdf: Path, row: dict, cache: Path, required: str | None, pending: ExitStack):
    folder = pdf.parent
    profile = json.loads((folder / "mineru.json").read_bytes())
    sig = profile["signature"] if "signature" in profile else _mobile_signature(profile.get("model"))
    _check(_SIG.fullmatch(sig) and (required is None or required == sig), "教材的解析配置未匹配。")
    digest = row["id"][:16]
    root = cache / digest[:2] / digest
    _check(root.resolve().is_relative_to(cache.resolve()), "缓存目录越界。")
    root.mkdir(parents=True, exist_ok=True)
    target = root / sig
    _check(target.resolve().is_relative_to(root.resolve()), "缓存位置超出工作区。")
    if target.exists():
        _check(target.is_dir() and (target / "manifest.json").is_file(), "现有缓存不完整，请在电脑端检查。")
        current = json.loads(_bounded(target / "manifest.json", MIB))
        _check(current.get("source_hash") == digest and current.get("signature") == sig
               and current.get("engine") == "mineru" and current.get("created_at"),
               "现有缓存与教材不匹配，已保留原文件。")
        return None
    _check((folder / "full.md").is_file(), "教材缺少 Markdown 解析结果。")
    storage = pending.enter_context(tempfile.TemporaryDirectory(dir=root, prefix=".incoming-"))
    stage = Path(storage) / "result"
    stage.mkdir()
    with (folder / "blocks.jsonl").open("rb") as stream, (stage / "full_content_list.json").open("wb") as out:
        count = 0
        out.write(b"[")
        for line in stream:
            block = json.loads(line)
            index = block.get("page_idx", block.get("page_index"))
            _check(type(index) is int and 0 <= index < row["pages"], "解析结果页码异常。")
            for path in _locations(block, row["pages"]):
                _check((folder / path).is_file(), "解析结果中有缺失的配图。")
            if count:
                out.write(b",")
            out.write(_json(block))
            count += 1
        _check(count, "缺少可用的内容块。")
        out.write(b"]")
    shutil.copyfile(folder / "full.md", stage / "full.md")
    if (folder / "images").is_dir():
        shutil.copytree(folder / "images", stage / "images")
    (stage / "manifest.json").write_bytes(_json({
        "engine": "mineru", "signature": sig, "source_hash": digest, "source_name": pdf.name,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }))
    return stage, target


def _receive(pack: Path, target: Path, cache: Path | None, signature: str | None) -> list[Path]:
    _check(not target.exists(), "请选择尚不存在的目标目录。")
    with tempfile.TemporaryDirectory(dir=target.parent, prefix=".receive-") as scratch:
        stage = Path(scratch) / "documents"
        stage.mkdir()
        verified = _unpack(pack, stage)
        if cache is not None:
            # Validate all parser profiles, blocks and image references before
            # publishing even the first book in a multi-book package.
            with ExitStack() as pending:
                jobs = [_prepare_parse(pdf, row, cache, signature, pending) for pdf, row in verified]
                for src, dst in filter(None, jobs):
                    src.rename(dst)
        stage.rename(target)
    return [target / pdf.relative_to(stage) for pdf, _ in verified]


def import_cache(pack: Path, target: Path, cache: Path, signature: str | None = None) -> list[Path]:
    """Add missing results for a trusted local pack. No running database is modified."""
    return _receive(Path(pack), Path(target), Path(cache), signature)


def main() -> None:
    parser = argparse.ArgumentParser(description="离线导出 PDF 和 MinerU 解析结果，或接收从平板导出的教材。")
    parser.add_argument("sources", nargs="+", type=Path, help="选择若干 PDF、知识库目录或一个待接收的 .dtkb 文件。")
    parser.add_argument("-o", "--output", required=True, type=Path, help="导出文件或接收目录，须尚不存在。")
    parser.add_argument("--cache", type=Path, help="电脑端 parse_cache 目录。接收时指定此项会补充缺失的解析缓存。")
    parser.add_argument("--signature", help="指定解析配置的 16 位编号。")
    parser.add_argument("--receive", action="store_true", help="校验并接收 .dtkb 文件。")
    args = parser.parse_args()
    try:
        if args.receive:
            _check(len(args.sources) == 1, "一次只接收一个教材包。")
            pdfs = _receive(args.sources[0], args.output, args.cache, args.signature)
            print(f"已接收 {len(pdfs)} 本教材。")
            for pdf in pdfs:
                print(pdf)
        else:
            count = export_pack(args.sources, args.output, args.cache, args.signature)
            print(f"已导出 {count} 本教材。{args.output}")
    except (OSError, ValueError, BadZipFile, KeyError, TypeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
