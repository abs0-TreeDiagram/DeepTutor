"""Round-trip tests use only temporary folders and synthetic memory records."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import memory
else:
    import memory

KEY = "m_01HZK4ABCDEFGHJKMNPQRSTVWX"
OTHER = "m_01HZK4ABCDEFGHJKMNPQRSTVWY"
PHONE = "b" * 32


def body(value, key=KEY):
    return f"# Preferences\n\n## Preferences\n\n- {value} [^1] <!--{key}-->\n\n---\n\n[^1]: chat:session-a\n"


def record(value):
    return {
        "doc": "L3/preferences", "id": KEY, "deleted": False, "text": value,
        "section": "Preferences", "refs": ["chat:session-a"], "clock": {PHONE: 1},
    }


class ExchangeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.a = self.root / "a"
        self.b = self.root / "b"
        self.prefs = "L3/preferences.md"
        self.draft = self.a / self.prefs
        self.remote = self.b / self.prefs
        self.file = self.root / "sample.dtmem"
        for root in [self.a, self.b]:
            (root / "L3").mkdir(parents=True)
        self.draft.write_text(body("例题先列变量。"), encoding="utf-8")

    def incoming(self, rows, version=1):
        self.file.write_text(
            json.dumps({"format": "dtmem", "version": version, "entries": rows}), encoding="utf-8"
        )
        return memory.preview_memory(self.b, self.file)

    def exchange(self):
        self.assertEqual(memory.export_memory(self.a, self.file), 1)
        plan = memory.preview_memory(self.b, self.file)
        self.assertEqual((plan.added, plan.updated, plan.deleted), (1, 0, 0))
        memory.apply_memory(plan, {})

    def test_only_consolidated_and_citations(self):
        (self.a / "trace").mkdir()
        (self.a / "trace" / "log.jsonl").write_text("sensitive private trace", encoding="utf-8")
        (self.a / "L2").mkdir()
        (self.a / "L2/chat.md").write_text(
            f"# Chats\n\n## Session\n\n- 合成内容[^{OTHER}]\n\n[^{OTHER}]: chat:one, quiz:two\n",
            encoding="utf-8",
        )
        self.assertEqual(memory.export_memory(self.a, self.file), 2)
        raw = self.file.read_text(encoding="utf-8")
        self.assertNotIn("sensitive", raw)
        self.assertNotIn(str(self.a), raw)
        preview = memory.preview_memory(self.b, self.file)
        self.assertEqual(list((self.b / "L3").iterdir()), [])
        self.assertEqual(list(self.b.iterdir()), [self.b / "L3"])
        memory.apply_memory(preview, {})
        self.assertEqual(memory.parse(self.remote.read_text(encoding="utf-8")).all_entries()[0].id, KEY)
        rows = memory.parse((self.b / "L2/chat.md").read_text(encoding="utf-8")).all_entries()
        self.assertEqual(rows[0].refs, ["chat:one", "quiz:two"])
        self.assertIsNone(memory.apply_memory(memory.preview_memory(self.b, self.file), {}))
        with self.assertRaises(ValueError):
            memory.export_memory(self.a, self.file)

    def test_parallel_edits_require_decision_then_converge(self):
        self.exchange()
        self.remote.write_text(body("平板选项。"), encoding="utf-8")
        self.draft.write_text(body("电脑选项。"), encoding="utf-8")
        pc_file = self.root / "pc.dtmem"
        memory.export_memory(self.a, pc_file)
        plan = memory.preview_memory(self.b, pc_file)
        self.assertEqual(len(plan.conflicts), 1)
        self.assertFalse(plan.changed)
        with self.assertRaises(ValueError):
            memory.apply_memory(plan, {})
        backup = memory.apply_memory(plan, {KEY: False})
        self.assertIn("平板选项", self.remote.read_text(encoding="utf-8"))
        self.assertTrue((backup / ".dtmem-state.json").exists())
        back = self.root / "back.dtmem"
        memory.export_memory(self.b, back)
        plan = memory.preview_memory(self.a, back)
        self.assertEqual(plan.updated, 1)
        self.assertFalse(plan.conflicts)
        backup = memory.apply_memory(plan, {})
        self.assertIn("电脑选项", (backup / self.prefs).read_text(encoding="utf-8"))
        self.assertIn("平板选项", self.draft.read_text(encoding="utf-8"))
        self.assertIsNone(memory.apply_memory(memory.preview_memory(self.a, pc_file), {}))

    def test_parallel_additions_and_deletion_do_not_resurrect(self):
        self.exchange()
        self.remote.write_text(body("仅保留新增。", OTHER), encoding="utf-8")
        before = memory.preview_memory(self.b, self.file)
        self.assertFalse(before.changed)
        self.assertFalse(before.conflicts)
        to_pc = self.root / "second.dtmem"
        memory.export_memory(self.b, to_pc)
        self.assertNotIn("例题", to_pc.read_text(encoding="utf-8"))
        changes = memory.preview_memory(self.a, to_pc)
        self.assertEqual((changes.added, changes.updated, changes.deleted), (1, 0, 1))
        memory.apply_memory(changes, {})
        self.assertNotIn("例题", self.draft.read_text(encoding="utf-8"))
        self.assertIn("新增", self.draft.read_text(encoding="utf-8"))
        self.assertIsNone(memory.apply_memory(memory.preview_memory(self.a, self.file), {}))

    def test_conflicting_delete_and_update(self):
        self.exchange()
        self.remote.write_text(body("修改后。"), encoding="utf-8")
        self.draft.write_text("", encoding="utf-8")
        erased = self.root / "erase.dtmem"
        memory.export_memory(self.a, erased)
        plan = memory.preview_memory(self.b, erased)
        self.assertTrue(plan.conflicts[0][1].deleted)
        memory.apply_memory(plan, {KEY: True})
        self.assertNotIn("修改后", self.remote.read_text(encoding="utf-8"))

    def test_mismatched_preview(self):
        plan = self.incoming([record("安卓偏好。")])
        self.remote.write_text(body("外部写入。"), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "重新预览"):
            memory.apply_memory(plan, {})
        self.assertIn("外部写入", self.remote.read_text(encoding="utf-8"))

    def test_android_fixture(self):
        plan = self.incoming([record("先说明有向曲面的法向选择。")])
        memory.apply_memory(plan, {})
        out = self.root / "reply.dtmem"
        memory.export_memory(self.b, out)
        self.assertEqual(json.loads(self.file.read_bytes()), json.loads(out.read_bytes()))

    def test_malformed_bundle_rejected_without_writes(self):
        row = record("test")
        for change in [
            {"id": "../path"}, {"doc": "L3/../../x"}, {"section": "x\n"},
            {"text": "test [^1]"}, {"text": "x\r\n# another"},
            {"refs": ["abc\u2028def"]}, {"refs": "fake"}, {"clock": {PHONE: True}},
            {"deleted": True}, {"clock": {PHONE: 1.2}}, {"clock": {}},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.incoming([{**row, **change}])
        with self.assertRaises(ValueError):
            self.incoming([row, row])
        with self.assertRaises(ValueError):
            self.incoming([row], version=2)
        self.assertFalse(self.remote.exists())

    def test_do_not_destroy_freeform_markdown(self):
        self.remote.write_text("## Custom\n\nFree form content\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "脚注"):
            self.incoming([record("你好")])

    def test_failure_rolls_back_files(self):
        self.remote.write_text(body("原内容。", OTHER), encoding="utf-8")
        plan = self.incoming([record("另一条。")])
        old = self.remote.read_bytes()
        real = memory._write

        def failing(path, *args, **kwargs):
            if path == (self.b / memory._STATE).resolve():
                raise OSError("模拟磁盘写入失败")
            real(path, *args, **kwargs)

        with patch.object(memory, "_write", side_effect=failing), self.assertRaises(OSError):
            memory.apply_memory(plan, {})
        self.assertEqual(self.remote.read_bytes(), old)


if __name__ == "__main__":
    unittest.main()
