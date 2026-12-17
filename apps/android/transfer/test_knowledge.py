"""Synthetic compatibility cases for dtkb. No serving process or working data required."""

import base64
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

if __package__:
    from . import knowledge as kb
else:
    import knowledge as kb


def make_fixture(root: Path, title: str = "微积分示例", n: int = 2) -> tuple[Path, Path]:
    source = root / "knowledge_bases" / "示例" / "raw" / (title + ".pdf")
    source.parent.mkdir(parents=True, exist_ok=True)
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    for i in range(n):
        page = writer.add_blank_page(width=480, height=560)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})
        })
        body = DecodedStreamObject()
        label = "f(x) = x^2" if i == 0 else "Derivative: f'(x) = 2x"
        body.set_data(f"BT /F1 22 Tf 40 460 Td (Page {i+1}) Tj 0 -60 Td ({label}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(body)
    with source.open("wb") as out:
        writer.write(out)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    sig = kb._mobile_signature("pipeline")
    cache = root / "parse_cache"
    work = cache / digest[:2] / digest[:16] / sig
    content = work / "result"
    (content / "images").mkdir(parents=True, exist_ok=True)
    image = content / "images" / "pt.png"
    image.write_bytes(base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    ))
    (work / "manifest.json").write_bytes(kb._json({
        "created_at": "2026-01-01", "source_hash": digest[:16],
        "engine": "mineru", "signature": sig
    }))
    (content / "full.md").write_text("$f(x)=x^2$\n\n![点](images/pt.png)\n\n$f'(x)=2x$", encoding="utf8")
    (content / "full_content_list.json").write_bytes(kb._json([
        {"page_idx": 0, "type": "header", "text": "不要索引页眉"},
        {"page_idx": 0, "type": "text", "text": "二次函数 $f(x)=x^2$。"},
        {"page_idx": n - 1, "type": "image", "image_caption": ["图一中的切点"], "img_path": "images/pt.png"},
        {"page_idx": n - 1, "type": "equation", "text": "求导得到 $f'(x)=2x$。"},
        {"page_idx": n - 1, "type": "list", "list_items": [["切线的斜率是导数。"]]},
    ]))
    return source, cache


class TransferTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source, self.cache = make_fixture(self.root)
        self.pack = self.root / "test.dtkb"
        self.receive = self.root / "receive"
        self.cache_dir = next(self.cache.rglob("manifest.json")).parent

    def test_one_book_roundtrip(self):
        self.assertEqual(kb.export_pack([self.source], self.pack), 1)
        cache = self.root / "new_cache"
        [pdf] = kb.import_cache(self.pack, self.receive, cache)
        self.assertEqual(pdf.read_bytes(), self.source.read_bytes())
        rows = (pdf.parent / "pages.jsonl").read_text(encoding="utf8").splitlines()
        self.assertNotIn("页眉", rows[0])
        self.assertIn("切线的斜率", json.loads(rows[1])["text"])
        self.assertEqual(json.loads(rows[1])["images"], ["images/pt.png"])
        self.assertEqual(json.loads(rows[1])["page"], 2)
        self.assertEqual(kb.export_pack([pdf], self.root / "repeat.dtkb", cache), 1)
        # A repeated import cannot overwrite a local edit.
        doc = next(cache.rglob("full.md"))
        doc.write_text("test")
        kb.import_cache(self.pack, self.root / "again", cache)
        self.assertEqual(doc.read_text(), "test")

    def test_mobile_to_desktop(self):
        kb.export_pack([self.source], self.pack)
        mobile = self.root / "mobile.dtkb"
        with ZipFile(self.pack) as source, ZipFile(mobile, "w") as dest:
            manifest = json.loads(source.read("manifest.json"))
            for name in source.namelist():
                if name.endswith("/mineru.json"):
                    data = b'{"model":"vlm"}'
                    manifest["books"][0]["files"]["mineru.json"] = hashlib.sha256(data).hexdigest()
                elif name == "manifest.json":
                    continue
                else:
                    data = source.read(name)
                dest.writestr(name, data)
            dest.writestr("manifest.json", kb._json(manifest))
        cache = self.root / "mobile_cache"
        kb.import_cache(mobile, self.receive, cache)
        self.assertEqual(next(cache.rglob("manifest.json")).parent.name, "43ad6fff03186f87")

    def test_multi_book_and_duplicate(self):
        make_fixture(self.root, title="长篇教材", n=181)
        self.assertEqual(kb.export_pack([self.source.parent.parent, self.source], self.pack), 2)
        self.assertEqual(len(kb.unpack_pack(self.pack, self.receive)), 2)

    def test_no_cache_and_incomplete_batch_do_not_leave_a_file(self):
        other, _ = make_fixture(self.root, title="缺失", n=5)
        with other.open("ab") as out:
            out.write(b"\n")
        with self.assertRaises(ValueError):
            kb.export_pack([self.source, other], self.pack)
        self.assertFalse(self.pack.exists())

    def test_malformed_last_book_does_not_publish_the_first(self):
        other, _ = make_fixture(self.root, title="第二册", n=4)
        kb.export_pack([self.source, other], self.pack)
        bad = self.root / "batch.dtkb"
        cache = self.root / "fresh"
        with ZipFile(self.pack) as src, ZipFile(bad, "w") as dest:
            manifest = json.loads(src.read("manifest.json"))
            last = manifest["books"][-1]
            for name in src.namelist():
                if name == "manifest.json":
                    continue
                data = src.read(name)
                if name == last["id"] + "/blocks.jsonl":
                    data = b'{"page_idx":999}\n'
                    last["files"]["blocks.jsonl"] = hashlib.sha256(data).hexdigest()
                dest.writestr(name, data)
            dest.writestr("manifest.json", kb._json(manifest))
        with self.assertRaisesRegex(ValueError, "页码异常"):
            kb.import_cache(bad, self.receive, cache)
        self.assertFalse(self.receive.exists())
        self.assertFalse(list(cache.rglob("manifest.json")))

    def test_duplicate_parser_requires_explicit_signature_or_matching_catalog(self):
        from shutil import copytree
        other = self.cache_dir.parent / ("f" * 16)
        copytree(self.cache_dir, other)
        manifest = other / "manifest.json"
        meta = json.loads(manifest.read_bytes())
        meta["signature"] = other.name
        manifest.write_bytes(kb._json(meta))
        with self.assertRaisesRegex(ValueError, "--signature"):
            kb.export_pack([self.source], self.pack)
        catalog_dir = self.source.parent.parent / "version-1"
        catalog_dir.mkdir()
        (catalog_dir / "source_pages.json").write_bytes(kb._json({"pages": [
            {"source_digest": kb._digest(self.source), "page_index": x,
             "document_key": self.source.name, "parser_signature": self.cache_dir.name}
            for x in range(2)
        ]}))
        self.assertEqual(kb.export_pack([self.source], self.pack), 1)

    def test_reject_unexpected_paths(self):
        kb.export_pack([self.source], self.pack)
        with ZipFile(self.pack, "a") as archive:
            archive.writestr("../secret", "stop")
        with self.assertRaises(ValueError):
            kb.unpack_pack(self.pack, self.receive)
        self.assertFalse((self.root / "secret").exists())
        self.assertFalse(self.receive.exists())

    def test_invalid_image_reference_rejected(self):
        listing = next(self.cache.rglob("*_content_list.json"))
        listing.write_bytes(kb._json([{"page_idx": 0, "img_path": "../../secret"}]))
        with self.assertRaises(ValueError):
            kb.export_pack([self.source], self.pack)

    def test_no_overwrite(self):
        self.pack.write_bytes(b"keep")
        with self.assertRaises(FileExistsError):
            kb.export_pack([self.source], self.pack)
        self.assertEqual(self.pack.read_bytes(), b"keep")

    def test_authenticity_checks(self):
        kb.export_pack([self.source], self.pack)
        bad = self.root / "bad.dtkb"
        with ZipFile(self.pack) as source, ZipFile(bad, "w") as dest:
            for name in source.namelist():
                dest.writestr(name, "wrong data" if name.endswith(".png") else source.read(name))
        with self.assertRaisesRegex(ValueError, "校验"):
            kb.unpack_pack(bad, self.receive)
        self.assertFalse(self.receive.exists())


if __name__ == "__main__":
    unittest.main()
