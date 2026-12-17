"""Local desktop transfer assistant. No workspace is opened until explicitly selected."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

if __package__:
    from . import knowledge
else:
    import knowledge


def _memory():
    # Keep the KB actions usable without starting the memory module or a server.
    if __package__:
        from . import memory
    else:
        import memory
    return memory


def memory_root(selected: Path) -> Path:
    folder = selected.resolve(strict=True)
    if not any((folder / name).is_dir() for name in ("L3", "L2")) and folder.name != "memory":
        folder = folder / "memory"
    if not folder.is_dir() or folder.resolve() != folder:
        raise ValueError("请选择账户的 memory 目录或其上级数据目录。")
    return folder


def cache_root(selected: Path) -> Path:
    folder = selected.resolve(strict=True)
    if folder.name in {"knowledge_bases", "parse_cache"}:
        folder = folder.parent
    cache = folder / "parse_cache"
    if not (cache.is_dir() or (folder / "knowledge_bases").is_dir()):
        raise ValueError("请选择含有 knowledge_bases 或 parse_cache 的工作区数据目录。")
    if cache.resolve() != cache or (cache.exists() and not cache.is_dir()):
        raise ValueError("请核对 parse_cache 目录，不能使用重定向路径。")
    return cache


def unused_target(folder: Path, pack: Path) -> Path:
    """Generate a fresh subdirectory. Never reuse a previous extraction."""
    if not folder.is_dir() or not pack.is_file() or pack.suffix.lower() != ".dtkb":
        raise ValueError("请选择有效的教材包和接收目录。")
    stem = "DeepTutor-" + pack.stem.strip(" .")[:52]
    result = folder / stem
    suffix = 1
    while result.exists() or result.is_symlink():
        suffix += 1
        result = folder / f"{stem}-{suffix}"
    return result


def can_apply(plan, decisions: dict[str, bool]) -> bool:
    return all(type(decisions.get(row.id)) is bool for row, _ in plan.conflicts)


def preview_rows(plan):
    rows = []
    for here, incoming in plan.conflicts:
        rows.append(("待选择", here, incoming))
    for incoming in plan.changed:
        here = plan.local.records.get(incoming.id)
        kind = "删除" if incoming.deleted else "新增" if here is None or here.deleted else "更新"
        rows.append((kind, here, incoming))
    return rows


def write_memory(plan, decisions):
    if not can_apply(plan, decisions):
        raise ValueError("请逐条处理冲突后再合并。")
    backup = _memory().apply_memory(plan, decisions)
    if backup is None:
        return "记忆已是最新版本。"
    return f"已保存记忆，修改前的备份位于\n{backup}"


def receive_books(pack: Path, target: Path, cache: Path) -> str:
    files = knowledge.import_cache(pack, target, cache)
    return (
        f"已接收 {len(files)} 本教材，并补充缺少的解析缓存。\n\n"
        "重启电脑版后，将接收目录下的 PDF 添加到知识库以建立索引。解析配置匹配时可复用缓存。\n\n"
        f"{target}"
    )


_BG = "#f3f6f5"
_PAPER = "#ffffff"
_INK = "#152e2e"
_MUTED = "#486361"
_TEAL = "#076b61"
_FONT = "Microsoft YaHei UI"
_LABELS = {
    "L3/profile": "个人背景", "L3/preferences": "个人偏好",
    "L3/recent": "近期学习", "L3/scope": "知识范围",
    "L2/chat": "对话摘要", "L2/quiz": "练习摘要", "L2/book": "阅读摘要",
    "L2/kb": "知识库摘要", "L2/notebook": "笔记摘要", "L2/cowriter": "写作摘要",
    "L2/partner": "伙伴摘要",
}


def _label(parent, text, size=10, color=_INK, bold=False, **kw):
    label = tk.Label(
        parent, text=text, justify="left", anchor="w", fg=color,
        bg=parent.cget("bg"), font=(_FONT, size, "bold" if bold else "normal"), **kw,
    )
    label.pack(anchor="w", fill="x")
    return label


def _button(parent, caption, click, primary=False):
    return ttk.Button(
        parent, text=caption, command=click,
        style="Main.TButton" if primary else "TButton", cursor="hand2",
    )


def _description(entry):
    if entry is None:
        return "无此条目"
    if entry.deleted:
        return "已删除"
    refs = "\n\n出处标识  " + " · ".join(entry.refs) if entry.refs else ""
    return f"{_LABELS.get(entry.doc, entry.doc)}\n\n{entry.text}{refs}"


class Preview:
    """Both versions remain readable. No conflict is preselected."""

    def __init__(self, app, plan):
        self.app, self.plan = app, plan
        self.rows = preview_rows(plan)
        self.decisions: dict[str, bool] = {}
        window = self.window = tk.Toplevel(app.window)
        window.title("核对记忆变更")
        window.configure(bg=_BG, padx=20, pady=18)
        window.transient(app.window)
        window.minsize(660, 415)
        _label(window, "核对记忆变更", 15, bold=True)
        summary = f"新增 {plan.added} 条，更新 {plan.updated} 条，删除 {plan.deleted} 条，冲突 {len(plan.conflicts)} 条。"
        if not self.rows:
            summary += "  无正文变化。合并只会记录版本信息。"
        _label(window, summary, color=_MUTED)
        footer = tk.Frame(window, bg=_BG)
        footer.pack(side="bottom", fill="x", pady=(14, 0))
        self.commit = _button(footer, "确认合并", self.apply, True)
        self.commit.pack(side="right")
        _button(footer, "取消", window.destroy).pack(side="right", padx=10)
        self.status = _label(footer, "", color=_TEAL)
        holder = tk.Frame(window, bg=_BG)
        holder.pack(fill="both", expand=True, pady=(12, 0))
        self.table = table = ttk.Treeview(
            holder, columns=("action", "label"), show="headings", height=10, selectmode="browse"
        )
        table.heading("action", text="变更")
        table.heading("label", text="分类")
        table.column("action", width=96, anchor="center")
        table.column("label", width=116, anchor="center")
        table.pack(side="left", fill="y")
        scroll = ttk.Scrollbar(holder, orient="vertical", command=table.yview)
        table.configure(yscrollcommand=scroll.set)
        scroll.pack(side="left", fill="y")
        for i, (kind, _, row) in enumerate(self.rows):
            table.insert("", "end", iid=str(i), values=(kind, _LABELS.get(row.doc, row.doc)))
        side = tk.Frame(holder, bg=_BG)
        side.pack(side="left", expand=True, fill="both", padx=(15, 0))
        self.texts = []
        self.choices = []
        for caption, action, value in [("电脑", "保留电脑内容", False), ("传入", "使用传入内容", True)]:
            bar = tk.Frame(side, bg=_BG)
            bar.pack(fill="x")
            button = _button(bar, action, lambda v=value: self.choose(v))
            button.pack(side="right", pady=(0, 4))
            self.choices.append(button)
            _label(bar, caption, 10, bold=True)
            box = tk.Frame(side, bg=_PAPER)
            box.pack(fill="both", expand=True, pady=(0, 6))
            text = tk.Text(box, wrap="word", width=44, height=5, relief="flat", padx=10,
                           pady=8, fg=_INK, bg=_PAPER, font=(_FONT, 10), state="disabled")
            text.pack(fill="both", side="left", expand=True)
            sb = ttk.Scrollbar(box, orient="vertical", command=text.yview)
            sb.pack(fill="y", side="right")
            text.configure(yscrollcommand=sb.set)
            self.texts.append(text)
        table.bind("<<TreeviewSelect>>", self.show)
        if self.rows:
            table.selection_set("0")
        self.show()
        window.grab_set()

    def show(self, event=None):
        selected = self.table.selection()
        i = int(selected[0]) if selected else -1
        row = self.rows[i] if i >= 0 else ("", None, None)
        for box, entry in zip(self.texts, row[1:]):
            box.configure(state="normal")
            box.delete("1.0", "end")
            box.insert("end", _description(entry))
            box.configure(state="disabled")
        for button in self.choices:
            button.configure(state="normal" if row[0] == "待选择" else "disabled")
        pending = len(self.plan.conflicts) - len(self.decisions)
        self.status.configure(text=f"还需处理 {pending} 处冲突。" if pending else "确认后会备份原文件。")
        self.commit.configure(state="normal" if can_apply(self.plan, self.decisions) else "disabled")

    def choose(self, incoming):
        if not self.table.selection():
            return
        i = int(self.table.selection()[0])
        kind, here, _ = self.rows[i]
        if kind != "待选择":
            return
        self.decisions[here.id] = incoming
        self.table.set(str(i), "action", "用传入" if incoming else "留电脑")
        for n, (local, _) in enumerate(self.plan.conflicts):
            if local.id not in self.decisions:
                self.table.selection_set(str(n))
                self.table.see(str(n))
                break
        self.show()

    def apply(self):
        if not can_apply(self.plan, self.decisions):
            return
        if not messagebox.askokcancel(
            "合并记忆", "建议先停止电脑版服务，避免同时写入。确认已核对来源与变更并执行合并？",
            parent=self.window, default="cancel"
        ):
            return
        self.window.destroy()
        self.app.submit("正在备份并合并记忆", lambda: write_memory(self.plan, self.decisions))


class Desktop:
    def __init__(self, window):
        self.window = window
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.running = False
        self.buttons = []
        window.title("DeepTutor Lite  ·  资料交换")
        window.configure(bg=_BG, padx=22, pady=18)
        window.protocol("WM_DELETE_WINDOW", self.close)
        style = ttk.Style()
        style.theme_use("clam")
        style.configure(".", font=(_FONT, 10), foreground=_INK, background=_BG)
        style.configure("TButton", background="#e6efec", borderwidth=0, padding=(13, 8), relief="flat")
        style.map("TButton", background=[("active", "#d5e6e1")])
        style.configure("Main.TButton", background=_TEAL, foreground=_PAPER)
        style.map("Main.TButton", background=[("disabled", "#d5e6e1"), ("active", "#08574f")])
        style.configure("TNotebook", borderwidth=0)
        style.configure("TNotebook.Tab", padding=(22, 10), font=(_FONT, 10, "bold"))
        style.map("TNotebook.Tab", foreground=[("selected", _TEAL)], background=[("selected", _PAPER)])
        style.configure("Treeview", background=_PAPER, fieldbackground=_PAPER, rowheight=31)
        style.map("Treeview", foreground=[("selected", _PAPER)], background=[("selected", _TEAL)])
        style.configure("Horizontal.TProgressbar", background=_TEAL, troughcolor="#e3ebe9")
        _label(window, "DeepTutor Lite", 11, _TEAL, True)
        _label(window, "电脑与平板之间的资料交换", 17, bold=True)
        _label(window, "本工具只处理所选的本地文件。只接收可信来源的资料包。", color=_MUTED)
        tabs = ttk.Notebook(window)
        tabs.pack(fill="both", expand=True, pady=(18, 12))
        self.folders = {}
        self.paths = {}
        for mode, title in (("kb", "教材"), ("mem", "长期记忆")):
            page = tk.Frame(tabs, bg=_PAPER, padx=20, pady=16)
            tabs.add(page, text=title)
            books = mode == "kb"
            _label(page, "工作区数据目录" if books else "账户记忆目录", 11, bold=True)
            hint = ("选择包含 knowledge_bases 和 parse_cache 的目录，通常是 data。"
                    if books else "选择账户的 data/memory 目录。切换工作区后仍使用同一份长期记忆。")
            _label(page, hint, color=_MUTED)
            bar = tk.Frame(page, bg=_PAPER)
            bar.pack(fill="x", pady=(8, 0))
            self.paths[mode] = tk.StringVar(window, value="尚未选择")
            self.button(bar, "选择目录", lambda k=mode: self.pick(k)).pack(side="right", padx=(8, 0))
            ttk.Entry(bar, textvariable=self.paths[mode], state="readonly", width=60).pack(
                fill="x", expand=True, side="left", ipady=6
            )
            if books:
                self.block(page, "导出到平板", "打包 PDF 原文、页码、插图和已完成的 MinerU 解析结果。",
                           ("选择 PDF", self.export_books), ("选择知识库", lambda: self.export_books(True)))
                self.block(page, "接收平板教材", "选择 .dtkb 文件，在新文件夹接收教材，并补充工作区的解析缓存。",
                           ("接收教材包", self.import_books))
            else:
                self.block(page, "导出到平板", "导出分类摘要、综合记忆、偏好和删除标记。文件为明文，请妥善保管。",
                           ("导出记忆包", self.export_memory))
                self.block(page, "从平板合并", "先查看 .dtmem 的变更。发生冲突时，可逐条选择保留哪一端的内容。",
                           ("预览记忆包", self.import_memory))
        self.bar = ttk.Progressbar(window, mode="indeterminate")
        self.bar.pack(fill="x", pady=(0, 6))
        self.status = _label(window, "请先选择本页所需的数据目录。", color=_MUTED)

    def close(self):
        if self.running:
            messagebox.showinfo("任务进行中", "请等待文件处理完成后再关闭窗口。", parent=self.window)
            return
        self.pool.shutdown(wait=False)
        self.window.destroy()

    def button(self, parent, title, click, primary=False):
        button = _button(parent, title, click, primary)
        self.buttons.append(button)
        return button

    def block(self, parent, title, hint, *actions):
        ttk.Separator(parent).pack(fill="x", pady=15)
        _label(parent, title, 11, bold=True)
        _label(parent, hint, color=_MUTED)
        line = tk.Frame(parent, bg=_PAPER)
        line.pack(fill="x", pady=(9, 0))
        for n, (label, click) in enumerate(actions):
            self.button(line, label, click, n == 0).pack(side="left", padx=(0, 9))

    def pick(self, mode):
        path = filedialog.askdirectory(parent=self.window, title="选择数据目录", mustexist=True)
        if not path:
            return
        try:
            folder = cache_root(Path(path)) if mode == "kb" else memory_root(Path(path))
        except (OSError, ValueError) as exc:
            self.warn(str(exc))
            return
        self.folders[mode] = folder
        self.paths[mode].set(str(folder.parent if mode == "kb" else folder))
        self.status.configure(text="目录已选择。请选择导出或接收。")

    def folder(self, mode):
        if mode not in self.folders:
            self.pick(mode)
        return self.folders.get(mode)

    def warn(self, message):
        messagebox.showerror("操作未完成", message, parent=self.window)

    def save_as(self, ext):
        name = "DeepTutor-" + datetime.now().strftime("%Y%m%d-%H%M%S") + "." + ext
        path = filedialog.asksaveasfilename(parent=self.window, title="另存为新的资料包", initialfile=name,
                                            defaultextension="." + ext, filetypes=[("资料包", "*." + ext)])
        if not path:
            return None
        dest = Path(path)
        if dest.exists() or dest.is_symlink() or dest.suffix.lower() != "." + ext:
            self.warn(f"请选择一个尚未使用的 .{ext} 文件名。")
            return None
        return dest

    def export_books(self, directory=False):
        cache = self.folder("kb")
        if not cache:
            return
        options = {"parent": self.window, "initialdir": str(cache.parent / "knowledge_bases")}
        if directory:
            selected = filedialog.askdirectory(title="选择一个知识库或 raw 目录", mustexist=True, **options)
            paths = [Path(selected)] if selected else []
        else:
            selected = filedialog.askopenfilenames(title="选择一本或多本教材", filetypes=[("PDF", "*.pdf")], **options)
            paths = [Path(p) for p in selected]
        if not paths:
            return
        dest = self.save_as("dtkb")
        if dest:
            def build():
                count = knowledge.export_pack(paths, dest, cache)
                return f"已导出 {count} 本教材。\n{dest}"
            self.submit("正在核对原页和解析结果", build)

    def import_books(self):
        cache = self.folder("kb")
        if not cache:
            return
        pack = filedialog.askopenfilename(parent=self.window, title="选择平板导出的教材包", filetypes=[("教材包", "*.dtkb")])
        if not pack:
            return
        folder = filedialog.askdirectory(parent=self.window, title="选择接收位置，工具会新建子目录", mustexist=True)
        if not folder:
            return
        try:
            target = unused_target(Path(folder), Path(pack))
        except (ValueError, OSError) as exc:
            self.warn(str(exc))
            return
        if messagebox.askokcancel("接收教材", f"建议先停止电脑版服务。将补充缺少的解析缓存，教材保存在\n{target}",
                                  parent=self.window, default="cancel"):
            self.submit("正在校验并接收教材", lambda: receive_books(Path(pack), target, cache))

    def export_memory(self):
        root = self.folder("mem")
        if root and (dest := self.save_as("dtmem")):
            def build():
                count = _memory().export_memory(root, dest)
                return f"已导出 {count} 条记忆。\n{dest}"
            self.submit("正在整理账户记忆", build)

    def import_memory(self):
        root = self.folder("mem")
        if not root:
            return
        path = filedialog.askopenfilename(parent=self.window, title="选择记忆包", filetypes=[("记忆包", "*.dtmem")])
        if path:
            self.submit("正在核对版本", lambda: _memory().preview_memory(root, Path(path)),
                        lambda plan: Preview(self, plan))

    def submit(self, title, task, callback=None):
        if self.running:
            return
        self.running = True
        self.bar.start(15)
        self.status.configure(text=title)
        for button in self.buttons:
            button.configure(state="disabled")
        pending = self.pool.submit(task)

        def poll():
            if not pending.done():
                self.window.after(100, poll)
                return
            self.running = False
            for button in self.buttons:
                button.configure(state="normal")
            self.bar.stop()
            try:
                result = pending.result()
                if callback:
                    callback(result)
                    self.status.configure(text="已核对记忆包。")
                else:
                    self.status.configure(text=result.splitlines()[0])
                    messagebox.showinfo("操作完成", result, parent=self.window)
            except Exception as exc:
                self.status.configure(text="操作未完成，请检查所选的文件和目录。")
                self.warn(str(exc) or "无法处理文件。")
        self.window.after(100, poll)


def main():
    root = tk.Tk()
    Desktop(root)
    root.mainloop()


if __name__ == "__main__":
    main()
