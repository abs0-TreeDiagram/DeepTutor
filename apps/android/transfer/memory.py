"""Exchange consolidated, account-level DT memory with DeepTutor Lite."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, replace
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile

_REPO = Path(__file__).resolve().parents[3]
if str(_REPO) not in sys.path:
    sys.path.insert(0, str(_REPO))

from deeptutor.services.memory.document import Document, Entry, parse, serialize
from deeptutor.services.memory.ids import is_entry_id
from deeptutor.services.memory.paths import L3_SLOTS, SURFACES

_LIMIT = 8 * 1024 * 1024
_STATE = ".dtmem-state.json"
_DOCS = tuple(f"L3/{s}" for s in L3_SLOTS) + tuple(f"L2/{s}" for s in SURFACES)
_TITLES = {
    "L3/preferences": "Preferences",
    "L3/profile": "User profile",
    "L3/recent": "Recent summary",
    "L3/scope": "Knowledge scope",
}
_FILES = [f"{doc}.md" for doc in _DOCS] + [_STATE]
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
_BULLET = re.compile(r"^\s*-\s+\S")
_REPLICA = re.compile(r"^[0-9a-f]{32}$")


def _require(ok: object, message: str = "记忆包格式有误。") -> None:
    if not ok:
        raise ValueError(message)


def _line(text: str, limit: int) -> bool:
    return (
        isinstance(text, str)
        and bool(text)
        and text == text.strip()
        and len(text.encode("utf-16-le")) <= 2 * limit
        and not _CONTROL.search(text)
    )


def _clock(raw: dict) -> dict[str, int]:
    _require(isinstance(raw, dict) and 1 <= len(raw) <= 128)
    for who, n in raw.items():
        _require(_REPLICA.fullmatch(who) and type(n) is int and 1 <= n <= 1_000_000_000)
    return raw


def _bump(clock: dict[str, int], actor: str) -> dict[str, int]:
    return _clock({**clock, actor: clock.get(actor, 0) + 1})


def _encode(value: object) -> bytes:
    data = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    _require(len(data) <= _LIMIT, "记忆文件超过 8 MiB。")
    return data


def _decode(payload: bytes) -> dict:
    try:
        data = json.loads(payload.decode("utf-8"))
    except (RecursionError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("记忆文件损坏或无法解析。") from exc
    _require(isinstance(data, dict) and type(data.get("version")) is int and data["version"] == 1)
    return data


def _read(path: Path) -> bytes:
    _require(path.is_file(), f"找不到文件 {path.name}。")
    with path.open("rb") as f:
        raw = f.read(_LIMIT + 1)
    _require(len(raw) <= _LIMIT, f"{path.name} 超过 8 MiB。")
    return raw


@dataclass(frozen=True)
class Record:
    id: str
    doc: str
    section: str
    text: str
    refs: tuple[str, ...]
    deleted: bool
    clock: dict[str, int]

    def __post_init__(self):
        _require(isinstance(self.id, str) and len(self.id) == 28 and is_entry_id(self.id))
        _require(self.doc in _DOCS and type(self.deleted) is bool)
        if self.deleted:
            _require(self.text == self.section == "" and not self.refs)
        else:
            _require(_line(self.section, 180) and _line(self.text, 4096))
            _require(not re.search(r"\[\^\d+\]$", self.text))
            _require(len(self.refs) <= 512 and all(_line(r, 1024) for r in self.refs))
            _require(len(set(self.refs)) == len(self.refs))
        _clock(self.clock)

    def digest(self) -> str:
        return hashlib.sha256(_encode([self.doc, self.section, self.text, self.refs, self.deleted])).hexdigest()


def _unpack(path: Path) -> list[Record]:
    obj = _decode(_read(path))
    values = obj.get("entries")
    _require(obj.get("format") == "dtmem" and isinstance(values, list) and len(values) <= 12_000)
    result = {}
    for item in values:
        _require(isinstance(item, dict) and isinstance(item.get("refs"), list))
        _require(all(k in item for k in ("id", "doc", "section", "text", "deleted", "clock")))
        row = Record(
            item["id"], item["doc"], item["section"], item["text"],
            tuple(item["refs"]), item["deleted"], item["clock"],
        )
        _require(row.id not in result, "记忆包包含重复编号。")
        result[row.id] = row
    return list(result.values())


def _safe_path(root: Path, rel: str) -> Path:
    path = root / rel
    _require(not path.is_symlink() and not path.parent.is_symlink() and path.resolve() == path,
             f"请使用真实目录。{rel} 含有路径重定向。")
    return path


def _snapshot(root: Path) -> dict[str, bytes | None]:
    _require(any((root / k).is_dir() for k in ("L3", "L2"))
             or (root.name == "memory" and root.is_dir()
                 and all(p.name in {_STATE, ".dtmem-backups", "trace", "backup"} for p in root.iterdir())),
             "请选择含有 L3 或 L2 子目录的长期记忆目录。")
    files: dict[str, bytes | None] = {}
    for key in _FILES:
        path = _safe_path(root, key)
        files[key] = _read(path) if path.exists() else None
    return files


def _document(name: str, raw: bytes | None) -> Document:
    if raw is None:
        return Document(title=_TITLES.get(name, name.split("/")[1] + " memory"))
    text = raw.decode("utf-8-sig")
    doc = parse(text)
    # Do not silently drop prose, unanchored bullets or unresolved footnotes on rewrite.
    bullets = [line for line in text.splitlines() if _BULLET.match(line)]
    known = [line for line in text.splitlines() if line.strip() and line.strip() != "---"
             and not line.startswith("[^") and not _BULLET.match(line)]
    expected = ([f"# {doc.title}"] if doc.title else []) + [f"## {title}" for title, _ in doc.sections]
    refs = {line.split("]:", 1)[0][2:] for line in text.splitlines()
            if line.startswith("[^") and "]:" in line}
    cited = {r for line in bullets for r in re.findall(r"\[\^(\d+)\]", line)}
    _require(
        len(bullets) == len(doc.all_entries())
        and [s.strip() for s in known] == expected
        and cited.issubset(refs),
        f"{name}.md 含有未识别的行或缺失的脚注，请先在电脑版记忆编辑器中核对。",
    )
    return doc


@dataclass
class _Local:
    root: Path
    original: dict[str, bytes | None]
    replica: str
    records: dict[str, Record]
    documents: dict[str, Document]

    def state(self, result: dict[str, Record]) -> bytes:
        _require(len(result) <= 12_000, "记忆条目数量超过上限。")
        return _encode({
            "format": "dtmem-state", "version": 1, "replica": self.replica,
            "records": {
                row.id: {"doc": row.doc, "digest": row.digest(), "clock": row.clock}
                for row in result.values()
            },
        })


def _local(root: Path) -> _Local:
    root = Path(root).resolve()
    files = _snapshot(root)
    stored = files[_STATE]
    previous: dict = {}
    actor = secrets.token_hex(16)
    if stored is not None:
        state = _decode(stored)
        _require(state.get("format") == "dtmem-state" and isinstance(state.get("records"), dict))
        actor = state.get("replica")
        _require(isinstance(actor, str) and _REPLICA.fullmatch(actor))
        previous = state["records"]
        for old in previous.values():
            _require(isinstance(old, dict) and old.get("doc") in _DOCS)
            _require(isinstance(old.get("digest"), str) and len(old["digest"]) == 64)
            _clock(old.get("clock"))
    rows: dict[str, Record] = {}
    documents = {}
    for key in _DOCS:
        documents[key] = doc = _document(key, files[key + ".md"])
        for entry in doc.all_entries():
            _require(entry.id not in rows, f"{key}.md 中存在重复条目编号，请先核对。")
            old = previous.get(entry.id)
            clock = old["clock"] if old else {actor: 1}
            row = Record(entry.id, key, entry.section, entry.text, tuple(entry.refs), False, clock)
            if old and row.digest() != old["digest"]:
                row = replace(row, clock=_bump(row.clock, actor))
            rows[row.id] = row
    for key, old in previous.items():
        if key not in rows:
            erased = Record(key, old["doc"], "", "", (), True, old["clock"])
            if erased.digest() != old["digest"]:
                erased = replace(erased, clock=_bump(erased.clock, actor))
            rows[key] = erased
    return _Local(root, files, actor, rows, documents)


def _write(path: Path, raw: bytes, *, create: bool = False) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if create:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0), 0o600)
        tmp = path
    else:
        fd, name = tempfile.mkstemp(prefix=".dtmem-", dir=path.parent)
        tmp = Path(name)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        if not create:
            os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def export_memory(root: Path, destination: Path) -> int:
    """Write an exclusive package and track local changes without exporting raw activity."""
    target = Path(destination)
    _require(target.suffix.lower() == ".dtmem", "请选择 .dtmem 文件。")
    _require(not target.exists() and not target.is_symlink(), "导出文件已存在，请另选文件名。")
    local = _local(root)
    state = local.state(local.records)
    payload = _encode({
        "format": "dtmem", "version": 1,
        "entries": [asdict(r) for r in local.records.values()],
    })
    _require(local.original == _snapshot(local.root), "导出期间本地记忆已变化，请重试。")
    if local.original[_STATE] != state:
        _write(local.root / _STATE, state)
    _write(target, payload, create=True)
    return sum(not row.deleted for row in local.records.values())


def _union(a: Record, b: Record) -> dict[str, int]:
    return {k: max(a.clock.get(k, 0), b.clock.get(k, 0)) for k in a.clock.keys() | b.clock.keys()}


@dataclass
class MergePlan:
    local: _Local
    result: dict[str, Record]
    changed: list[Record]
    conflicts: list[tuple[Record, Record]]

    @property
    def added(self) -> int:
        return sum(r.id not in self.local.records or self.local.records[r.id].deleted for r in self.changed)

    @property
    def updated(self) -> int:
        return len(self.changed) - self.added - self.deleted

    @property
    def deleted(self) -> int:
        return sum(r.deleted for r in self.changed)


def preview_memory(root: Path, source: Path) -> MergePlan:
    """Plan all changes in memory. No temporary files or metadata are written."""
    local = _local(root)
    result = local.records.copy()
    changed = []
    conflicts = []
    for b in _unpack(Path(source)):
        a = result.get(b.id)
        if a is None:
            result[b.id] = b
            if not b.deleted:
                changed.append(b)
            continue
        clock = _union(a, b)
        if a.digest() == b.digest():
            result[a.id] = replace(a, clock=clock)
        elif a.clock == b.clock:
            conflicts.append((a, b))
        elif clock == a.clock:
            continue
        elif clock == b.clock:
            result[a.id] = b
            changed.append(b)
        else:
            conflicts.append((a, b))
    return MergePlan(local, result, changed, conflicts)


def _render(local: _Local, result: dict[str, Record]) -> dict[str, bytes]:
    changes = {}
    for key, doc in local.documents.items():
        old = {r.id: r.digest() for r in local.records.values() if not r.deleted and r.doc == key}
        rows = [r for r in result.values() if not r.deleted and r.doc == key]
        if {r.id: r.digest() for r in rows} == old:
            continue
        out = Document(doc.title, [(s, []) for s, _ in doc.sections])
        for row in rows:
            out.section_entries(row.section).append(Entry(row.id, row.section, row.text, list(row.refs)))
        rendered = serialize(out)
        _require(
            {e.id: e for e in parse(rendered).all_entries()} == {e.id: e for e in out.all_entries()},
            f"{key} 含有无法保存的脚注格式。请核对原条目。",
        )
        changes[key + ".md"] = rendered.encode()
    state = local.state(result)
    if state != local.original[_STATE]:
        changes[_STATE] = state
    return changes


def apply_memory(plan: MergePlan, decisions: dict[str, bool]) -> Path | None:
    """Resolve explicit choices. True chooses incoming. Recheck the preview before writing."""
    local = plan.local
    result = plan.result.copy()
    for a, b in plan.conflicts:
        _require(type(decisions.get(a.id)) is bool, f"请先处理冲突 {a.id}。")
        picked = b if decisions[a.id] else a
        result[a.id] = replace(picked, clock=_bump(_union(a, b), local.replica))
    updates = _render(local, result)
    _require(_snapshot(local.root) == local.original, "预览后本地记忆已经变化，请重新预览。")
    if not updates:
        return None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f") + "-" + secrets.token_hex(3)
    dest = _safe_path(local.root, ".dtmem-backups/" + stamp)
    dest.mkdir(parents=True, mode=0o700)
    new_files = []
    for rel in updates:
        prior = local.original[rel]
        if prior is None:
            new_files.append(rel)
        else:
            _write(dest / rel, prior, create=True)
    _write(dest / "manifest.json", _encode({"changed": list(updates), "created": new_files}), create=True)
    written = []
    try:
        for rel, data in updates.items():
            path = _safe_path(local.root, rel)
            before = local.original[rel]
            _require((_read(path) if path.exists() else None) == before,
                     "写入期间本地记忆已经变化，请重新预览。")
            _write(path, data, create=before is None)
            written.append(rel)
    except BaseException:
        for rel in reversed(written):
            path = _safe_path(local.root, rel)
            if path.exists() and _read(path) == updates[rel]:
                old = local.original[rel]
                if old is None:
                    path.unlink()
                else:
                    _write(path, old)
        raise
    return dest


def main() -> int:
    parser = argparse.ArgumentParser(description="在电脑版与 DeepTutor Lite 之间交换长期记忆")
    parser.add_argument("--root", type=Path, required=True, help="包含 L2 或 L3 的记忆目录")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("export").add_argument("destination", type=Path)
    load = commands.add_parser("import")
    load.add_argument("source", type=Path)
    load.add_argument("--apply", action="store_true", help="确认应用预览")
    load.add_argument("--prefer-local", action="append", default=[], metavar="ID")
    load.add_argument("--prefer-incoming", action="append", default=[], metavar="ID")
    args = parser.parse_args()
    try:
        if args.command == "export":
            print(f"已导出 {export_memory(args.root, args.destination)} 条记忆。")
            return 0
        plan = preview_memory(args.root, args.source)
        print(f"新增 {plan.added} 条，更新 {plan.updated} 条，删除 {plan.deleted} 条，冲突 {len(plan.conflicts)} 条。")
        for row in plan.changed:
            print(row.id, row.doc, row.text if not row.deleted else "删除 " + plan.local.records[row.id].text)
        for a, b in plan.conflicts:
            print(a.id, a.doc, "本地", a.text or "已删除", "传入", b.text or "已删除")
        if not args.apply:
            print("仅预览，尚未写入。")
            return 0
        _require(not (set(args.prefer_local) & set(args.prefer_incoming)), "同一条冲突只能指定一个选择。")
        decisions = {key: False for key in args.prefer_local}
        decisions.update({key: True for key in args.prefer_incoming})
        backup = apply_memory(plan, decisions)
        print(f"已保存，原文件备份位于 {backup}。" if backup else "无需更新。")
        return 0
    except (OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
