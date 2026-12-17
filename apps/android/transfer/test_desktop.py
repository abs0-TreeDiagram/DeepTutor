"""Headless checks for the desktop exchange assistant. No Tk window is created."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

if __package__:
    from . import desktop, knowledge, memory
    from .test_knowledge import make_fixture
    from .test_memory import KEY, body
else:
    import desktop
    import knowledge
    import memory
    from test_knowledge import make_fixture
    from test_memory import KEY, body


class DesktopChecks(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_picker_distinguishes_kb_directory_and_account_memory(self):
        account = self.root / "data"
        kb = account / "knowledge_bases"
        kb.mkdir(parents=True)
        mem = account / "memory"
        mem.mkdir()
        for path in (account, kb):
            self.assertEqual(desktop.cache_root(path), (account / "parse_cache").resolve())
        self.assertFalse((account / "parse_cache").exists())
        for path in (account, mem):
            self.assertEqual(desktop.memory_root(path), mem.resolve())
        with self.assertRaises(ValueError):
            desktop.memory_root(kb)
        with self.assertRaises(ValueError):
            desktop.cache_root(mem)
        with self.assertRaises(ValueError):
            desktop.cache_root(self.root)

    def test_receive_in_new_folder_never_overwrites(self):
        fixture, source_cache = make_fixture(self.root)
        dest = self.root / "平板.dtkb"
        knowledge.export_pack([fixture], dest, source_cache)
        first = desktop.unused_target(self.root, dest)
        first.mkdir()
        second = desktop.unused_target(self.root, dest)
        self.assertNotEqual(first, second)
        cache = self.root / "接收目录" / "parse_cache"
        note = desktop.receive_books(dest, second, cache)
        self.assertIn("已接收 1 本", note)
        self.assertTrue(list(cache.rglob("manifest.json")))
        self.assertEqual(list(first.iterdir()), [])
        self.assertEqual(next(second.rglob("*.pdf")).read_bytes(), fixture.read_bytes())

    def test_import_into_new_account_then_preview_conflict(self):
        pc = self.root / "memory"
        other = self.root / "other"
        pc.mkdir()
        (other / "L3").mkdir(parents=True)
        relative = "L3/preferences.md"
        source = self.root / "sample.dtmem"
        (other / relative).write_text(body("旧偏好"), encoding="utf-8")
        memory.export_memory(other, source)
        preview = desktop._memory().preview_memory(pc, source)
        self.assertTrue(desktop.can_apply(preview, {}))
        self.assertEqual(desktop.preview_rows(preview)[0][0], "新增")
        self.assertFalse((pc / relative).exists())
        desktop.write_memory(preview, {})
        (pc / relative).write_text(body("电脑偏好"), encoding="utf-8")
        (other / relative).write_text(body("平板偏好"), encoding="utf-8")
        source = self.root / "changed.dtmem"
        memory.export_memory(other, source)
        preview = memory.preview_memory(pc, source)
        self.assertEqual(desktop.preview_rows(preview)[0][0], "待选择")
        self.assertFalse(desktop.can_apply(preview, {}))
        with self.assertRaises(ValueError):
            desktop.write_memory(preview, {})
        self.assertIn("电脑偏好", (pc / relative).read_text(encoding="utf-8"))
        self.assertTrue(desktop.can_apply(preview, {KEY: False}))
        self.assertTrue(desktop.can_apply(preview, {KEY: True}))
        self.assertIn("备份", desktop.write_memory(preview, {KEY: True}))
        self.assertIn("平板偏好", (pc / relative).read_text(encoding="utf-8"))

    def test_no_path_guessing_for_empty_root(self):
        with self.assertRaises(ValueError):
            desktop.memory_root(self.root)
        with self.assertRaises(ValueError):
            desktop.unused_target(self.root, self.root / "unknown.dtkb")
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
