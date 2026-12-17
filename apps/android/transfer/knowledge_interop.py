"""Optional offline round trip after running :app:assembleDebug and :app:testDebugUnitTest.

Uses only synthetic fixtures, the compiled Kotlin classes and downloaded test jars.
The JVM fixture supplies the known synthetic PDF page count in place of PdfRenderer.
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

if __package__:
    from . import knowledge
    from .test_knowledge import make_fixture
else:
    import knowledge
    from test_knowledge import make_fixture


_JAVA = """
import java.io.*;
import java.nio.file.*;
import org.deeptutor.lite.*;

public class KnowledgeInterop {
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        var library = new KnowledgeLibrary(root.resolve("android").toFile(),
            pdf -> pdf.getParentFile().getName().equals(args[1]) ? 2 : 181);
        File archive = root.resolve("from-pc.dtkb").toFile();
        if (library.importPack(new FileInputStream(archive)) != 2) throw new AssertionError();
        if (library.importPack(new FileInputStream(archive)) != 0) throw new AssertionError();
        if (library.books().size() != 2) throw new AssertionError();
        for (Book book : library.books()) {
            int expected = book.getPages();
            String id = book.getId();
            var hits = library.search(id, "切线的斜率", 3);
            if (hits.isEmpty() || hits.get(0).getPage() != expected) throw new AssertionError(hits);
            if (library.imageFiles(id, expected).size() != 1) throw new AssertionError();
            if (!library.pageText(id, expected).contains("f'(x)=2x")) throw new AssertionError();
            library.exportPack(id, new FileOutputStream(root.resolve("out-" + expected + ".dtkb").toFile()));
        }
        // Simulate a fresh parse by consuming a cloud archive without a network request.
        Path job = Files.createDirectory(root.resolve(args[1]));
        Files.copy(library.pdf(args[1]).toPath(), job.resolve("source.pdf"));
        MinerUResults.INSTANCE.append(root.resolve("cloud.zip").toFile(), job.toFile(), 0, 2);
        Files.writeString(job.resolve("mineru.json"), "{\\"model\\":\\"vlm\\"}");
        var direct = new KnowledgeLibrary(Files.createDirectory(root.resolve("direct")).toFile(), pdf -> 2);
        direct.addParsed(job.toFile(), "微积分", 2);
        direct.exportPack(args[1], new FileOutputStream(root.resolve("out-cloud.dtkb").toFile()));
    }
}
"""


def _jar(name: str) -> Path:
    gradle = Path(os.environ.get("GRADLE_USER_HOME", Path.home() / ".gradle"))
    parent = gradle / "caches/modules-2/files-2.1" / name
    candidates = sorted(path for path in parent.glob("*/*.jar") if not path.name.endswith("-sources.jar"))
    if not candidates:
        raise FileNotFoundError(f"Missing test dependency. Build :app:testDebugUnitTest first. {name}")
    return candidates[0]


def main() -> None:
    classes = Path(__file__).resolve().parents[1] / "app/build/tmp/kotlin-classes/debug"
    if not (classes / "org/deeptutor/lite/KnowledgeLibrary.class").exists():
        raise FileNotFoundError("Build :app:assembleDebug before running this test.")
    java_home = os.environ.get("JAVA_HOME")
    java = shutil.which("java", path=str(Path(java_home) / "bin") if java_home else None)
    if not java:
        raise FileNotFoundError("Set JAVA_HOME to a JDK with Java source-file support.")
    classpath = os.pathsep.join(map(str, [
        classes, _jar("org.jetbrains.kotlin/kotlin-stdlib/2.1.20"), _jar("org.json/json/20250107"),
    ]))
    with TemporaryDirectory(prefix="dtkb-check-") as directory:
        root = Path(directory)
        short, cache = make_fixture(root)
        long, _ = make_fixture(root, title="长篇", n=181)
        knowledge.export_pack([short, long], root / "from-pc.dtkb")
        content = next((cache / knowledge._digest(short)[:2] / knowledge._digest(short)[:16]).rglob("full.md")).parent
        with ZipFile(root / "cloud.zip", "w") as z:
            for file in content.rglob("*"):
                if file.is_file():
                    z.write(file, file.relative_to(content).as_posix())
        code = root / "KnowledgeInterop.java"
        code.write_text(_JAVA, encoding="utf8")
        subprocess.run(
            [java, "-Dfile.encoding=UTF-8", "-classpath", classpath, str(code), directory, knowledge._digest(short)],
            check=True, timeout=90,
        )
        for case, pdf in (("2", short), ("181", long), ("cloud", short)):
            target = root / ("received-" + case)
            desktop = root / ("desktop-" + case)
            [received] = knowledge.import_cache(root / ("out-" + case + ".dtkb"), target, desktop)
            if received.read_bytes() != pdf.read_bytes():
                raise AssertionError("PDF changed in transit")
            knowledge.export_pack([received], root / ("returned-" + case + ".dtkb"), desktop)
        print("PASS: Python → JVM → Python, 2-page and 181-page books, simulated MinerU → desktop.")


if __name__ == "__main__":
    main()
