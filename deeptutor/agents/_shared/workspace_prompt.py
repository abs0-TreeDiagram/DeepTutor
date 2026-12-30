"""Model-facing description of the user Content Workspace.

Two artifacts live here and they have different cache contracts:

* :func:`workspace_system_note` — the standing workspace rules. In the chat
  loop this text is replayed as a runtime snapshot, and deep_question /
  deep_research put it in their system prompts; both are part of the cached
  prompt prefix, so it must be **byte-identical across the turns of a
  session**. It therefore never names the per-turn output folder; it points at
  the current user message for the exact path instead.
* :func:`workspace_turn_note` — the per-turn writable path. Turn-level state
  may only enter the request *after* the cached prefix, so the chat loop and
  those pipelines append this line to the user message, which is fresh bytes
  on every turn.
"""

from __future__ import annotations

from deeptutor.core.context import UnifiedContext


def workspace_system_note(
    context: UnifiedContext,
    *,
    language: str,
    allow_export: bool = False,
    state_turn_path: bool = True,
) -> str:
    """Describe only logical workspace paths; never expose host paths.

    Every caller passes ``state_turn_path=False``: the chat-loop snapshot and
    the deep_question / deep_research system prompts are all reused as a
    cached prefix, so the note stays byte-stable across turns and the exact
    path goes to the user message via :func:`workspace_turn_note`.
    ``state_turn_path=True`` embeds the exact turn output folder; it is only
    for a prompt that is never reused across turns.
    """
    workspace = context.runtime.workspace
    if workspace is None:
        return ""
    output = workspace.logical_output_dir
    if language.lower().startswith("zh"):
        writable = (
            f"本轮唯一默认可写目录是 `{output}/`；"
            if state_turn_path
            else (
                "本轮唯一默认可写目录是 outputs/ 下为本轮新建的专属文件夹；"
                "本轮的确切 workspace 相对路径已在当前用户消息中给出。"
            )
        )
        export = (
            "若用户明确要求把产物写到 outputs/ 之外，使用 workspace_export 请求一次性授权；"
            "不要尝试绕过授权。"
            if allow_export
            else "不要写入 outputs/ 之外的位置。"
        )
        return (
            "[用户 Workspace]\n"
            "你可以用 workspace_list、workspace_search 和 workspace_read 查看用户允许读取的文件。"
            "在声称本地文件不可用前，必须先使用这些工具确认。\n"
            f"{writable}所有新建、下载、解压、代码和生成素材都必须"
            "保存在其中。若本轮另有项目授权，项目文件须通过 project_files 维护。不要暴露或猜测宿主机绝对路径。\n"
            "exec 代码需读取 workspace 中已有的二进制文件时，用环境变量 "
            "DEEPTUTOR_WORKSPACE_ROOT 与 workspace 工具返回的精确相对路径拼接；"
            "不要输出该环境变量的值。\n"
            "要让用户打开文件，先调用 workspace_present，再在 Markdown 中使用它返回的精确相对"
            f"路径。不要直接粘贴内部下载 URL。{export}"
        )
    writable = (
        f"The only default writable directory for this turn is `{output}/`. "
        if state_turn_path
        else (
            "The only default writable directory for this turn is the turn's own output folder "
            "under `outputs/`; its exact workspace-relative path is stated in the current user "
            "message. "
        )
    )
    export = (
        "If the user explicitly asks to write a result outside outputs/, request one-time "
        "authorization with workspace_export; never try to bypass it."
        if allow_export
        else "Do not write outside outputs/."
    )
    return (
        "[User workspace]\n"
        "Use workspace_list, workspace_search, and workspace_read to inspect files the user "
        "made available. Before saying a local file is unavailable, check with these tools.\n"
        f"{writable}Save every new, "
        "downloaded, extracted, coded, or generated file there. For separately authorized "
        "project files use project_files. Never expose or guess host "
        "absolute paths.\n"
        "When exec code must open an existing binary workspace file, join the "
        "DEEPTUTOR_WORKSPACE_ROOT environment variable with the exact relative path returned "
        "by a workspace tool; never print the variable's value.\n"
        "To let the user open a file, call workspace_present first, then use the exact relative "
        f"path it returns in Markdown. Never paste an internal download URL. {export}"
    )


def _project_note(context: UnifiedContext, language: str) -> str:
    grant = context.runtime.project_grant
    if not grant:
        return ""
    if not grant.project:
        return (
            "\n[未选择项目。可用 project_files 只读查阅工作区共享资料。]"
            if language.lower().startswith("zh")
            else "\n[No project selected. Use project_files for read-only shared materials.]"
        )
    if language.lower().startswith("zh"):
        return (
            f"\n[本轮授权项目「{grant.name}」。以前轮次的项目选择不适用于本轮。"
            "除临时输出外，可用 project_files 在该项目内持续整理和维护文件，无需逐次申请导出。"
            "涉及项目工作时先列目录，按需阅读追踪文档。修改前读取最新版本，若有冲突先合并。"
            "公共资料用 shared=true 读取。仅当本轮提供 exec 时，用 Python 处理 stage 取出的副本，成果用 save_output 存入项目。"
            "只将与当前工作有关的资料和进展写入项目。]\n"
            + (f"项目说明与指令：{grant.instructions}" if grant.instructions else "")
        )
    return (
        f"\n[Active project for this turn: {grant.name}. Disregard prior project selections. "
        "Use project_files for persistent work here without an export request. List first, "
        "read relevant progress notes and merge conflicts against the latest version. "
        "Shared materials are read-only (shared=true). Use stage for Python copies and "
        "save_output to persist results. Keep unrelated content out of this project.]\n"
        + (f"Project instructions: {grant.instructions}" if grant.instructions else "")
    )


def workspace_turn_note(context: UnifiedContext, *, language: str) -> str:
    """The per-turn writable path, delivered after the cached prompt prefix.

    The chat loop appends this to the trailing user message. The exact path
    must never enter a replayed snapshot: its value changes every turn, and a
    changed snapshot is cut out of the middle of the replayed history, which
    would invalidate the prompt cache from that point onward. The trailing
    user message is fresh bytes on every turn, so it is the one cache-safe
    position for turn-level state.
    """
    workspace = context.runtime.workspace
    if workspace is None:
        return ""
    output = workspace.logical_output_dir
    if language.lower().startswith("zh"):
        return (
            "[本轮可写输出目录（workspace 相对路径）：`" + output + "/`。"
            "本轮新建、下载、解压、编写或生成的文件都保存在该目录下。]"
        ) + _project_note(context, language)
    return (
        "[This turn's writable output folder (workspace-relative): `" + output + "/`. "
        "Save every new, downloaded, extracted, coded, or generated file of this turn "
        "under it.]"
    ) + _project_note(context, language)


__all__ = ["workspace_system_note", "workspace_turn_note"]
