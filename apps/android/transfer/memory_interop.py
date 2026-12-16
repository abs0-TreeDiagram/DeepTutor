"""Exchange synthetic DT Markdown with the compiled Kotlin memory implementation."""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch

if __package__:
    from .knowledge_interop import _jar
else:
    from knowledge_interop import _jar


_JAVA = """
import java.nio.file.*;
import java.util.*;
import org.deeptutor.lite.*;

public class MemoryInterop {
    private static final MemoryExchange codec = MemoryExchange.INSTANCE;
    private static final String pad = "b".repeat(32);

    private static List<MemoryEntry> read(Path file) throws Exception {
        try (var stream = Files.newInputStream(file)) { return codec.decode(stream); }
    }

    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        var old = read(root.resolve("from-pc.dtmem"));
        var tablet = new ArrayList<MemoryEntry>();
        for (var row : codec.plan(List.of(), old).resolve(pad, Map.of())) {
            switch (row.getText()) {
                case "先讲定义。" -> {
                    if (!row.getRefs().equals(List.of("chat:first", "quiz:second")))
                        throw new AssertionError("Missing references");
                    tablet.add(row.edited(pad, "先举例，再介绍定理。"));
                }
                case "过期的课程偏好。" -> tablet.add(row.edited(pad, null));
                case "正在熟悉微积分。" -> tablet.add(row.edited(pad, "已学到多元积分。"));
                case "练习了向量与曲面。" -> tablet.add(row);
                default -> throw new AssertionError("Unexpected entry");
            }
        }
        if (tablet.size() != 4) throw new AssertionError("Expected four desktop entries");
        tablet.add(MemoryEntry.Companion.create(pad, "L3/recent", "在平板上学习曲率。", List.of("chat")));
        var stale = codec.plan(tablet, old);
        if (!stale.getConflicts().isEmpty() || !stale.resolve(pad, Map.of()).equals(tablet))
            throw new AssertionError("Old file restored a removed or edited entry");
        Path out = root.resolve("from-pad.dtmem");
        Files.write(out, codec.encode(tablet));
        if (!read(out).equals(tablet)) throw new AssertionError("Tablet record changed during export");
    }
}
"""


def _check(condition: object, why: str) -> None:
    if not condition:
        raise AssertionError(why)


def main() -> None:
    classes = Path(__file__).resolve().parents[1] / "app/build/tmp/kotlin-classes/debug"
    if not (classes / "org/deeptutor/lite/MemoryExchange.class").exists():
        raise FileNotFoundError("Build :app:assembleDebug before running this test.")
    home = os.environ.get("JAVA_HOME")
    java = shutil.which("java", path=str(Path(home) / "bin") if home else None)
    if not java:
        raise FileNotFoundError("Set JAVA_HOME to a JDK with Java source-file support.")
    classpath = os.pathsep.join(map(str, [
        classes, _jar("org.jetbrains.kotlin/kotlin-stdlib/2.1.20"), _jar("org.json/json/20250107"),
    ]))
    with TemporaryDirectory(prefix="dtmem-check-") as directory, patch.dict(os.environ, DEEPTUTOR_HOME=directory):
        root = Path(directory)
        if __package__:
            from . import memory
        else:
            import memory

        account = root / "memory"
        (account / "L3").mkdir(parents=True)
        (account / "L2").mkdir()
        pref = account / "L3/preferences.md"
        profile = account / "L3/profile.md"
        original = account / "L2/chat.md"
        edit, delete, conflict, keep, local = [f"m_{n:026d}" for n in range(1, 6)]
        pref.write_text(
            f"## Preferences\n\n- 先讲定义。 [^1], [^2] <!--{edit}-->\n"
            f"- 过期的课程偏好。 [^1] <!--{delete}-->\n\n---\n\n"
            "[^1]: chat:first\n[^2]: quiz:second\n", encoding="utf8",
        )
        profile.write_text(f"## 背景\n- 正在熟悉微积分。 <!--{conflict}-->\n", encoding="utf8")
        original.write_text(f"## 近期对话\n- 练习了向量与曲面。 <!--{keep}-->\n", encoding="utf8")
        before = original.read_bytes()
        pc, pad, after = [root / f"{name}.dtmem" for name in ("from-pc", "from-pad", "after")]
        _check(memory.export_memory(account, pc) == 4, "Missing desktop fixture")
        code = root / "MemoryInterop.java"
        code.write_text(_JAVA, encoding="utf8")
        subprocess.run(
            [java, "-Dfile.encoding=UTF-8", "-classpath", classpath, str(code), directory],
            check=True, timeout=90,
        )
        _check("过期的课程偏好" not in pad.read_text(encoding="utf8"), "Removed text leaked")
        profile.write_text(f"## 背景\n- 正在学习概率论。 <!--{conflict}-->\n", encoding="utf8")
        (account / "L3/scope.md").write_text(f"## 课程\n- 电脑新增。 <!--{local}-->\n", encoding="utf8")
        preview = memory.preview_memory(account, pad)
        _check((preview.added, preview.updated, preview.deleted) == (1, 1, 1), "Incorrect preview")
        _check([a.id for a, _ in preview.conflicts] == [conflict], "Missing concurrent edit")
        backup = memory.apply_memory(preview, {conflict: False})
        _check(backup and (backup / "L3/preferences.md").exists(), "Missing backup")
        _check(memory.export_memory(account, after) == 5, "Missing records after merge")
        merged = {r.id: r for r in memory._unpack(after)}
        _check(merged[edit].text == "先举例，再介绍定理。", "Lost tablet edit")
        _check(merged[edit].refs == ("chat:first", "quiz:second"), "Lost footnotes")
        _check(merged[delete].deleted and not merged[delete].text, "Missing deletion marker")
        _check(merged[conflict].text == "正在学习概率论。", "Wrong conflict choice")
        _check(original.read_bytes() == before and keep in merged, "Unchanged document rewritten")
        _check(merged[local].text == "电脑新增。", "Lost local addition")
        _check(any(r.text == "在平板上学习曲率。" for r in merged.values()), "Lost tablet addition")
        for previous in (pc, pad, after):
            replay = memory.preview_memory(account, previous)
            _check(not replay.changed and not replay.conflicts, "Stale import changed records")
            _check(memory.apply_memory(replay, {}) is None, "Redundant import wrote to disk")
        print("PASS: Python → Kotlin/JVM → Python, Chinese text, references, edits, conflicts, deletion and replay.")


if __name__ == "__main__":
    main()
