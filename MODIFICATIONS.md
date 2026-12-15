# 本仓库相对上游 HKUDS/DeepTutor 的改动

基线：`v1.7.7`。分支：`abs0-dev`。所有改动按"一项一提交"记录，提交信息写明原因，便于与上游合并时判断取舍。

## 1. 不再向学习者显示空的 DSML 工具调用信封

- **提交**：见 `git log --grep="DSML"`
- **文件**：`deeptutor/agents/loop/dsml_tool_calls.py`、`deeptutor/agents/loop/agent_loop.py`
- **症状**（2026-11-12，1.7.4）：精通之路某一轮的回答正文就是 `<｜｜DSML｜｜ calls>  </｜｜DSML｜｜ calls>`，即模型输出了一个不含任何 `invoke` 的空信封，解析器找不到调用就把原文返回；由于文本非空，循环里"无法生成有效回答"的兜底也不会触发，标记直接显示给学习者。
- **改法**：
  - 新增 `strip_dsml_markup()`，只删除信封包裹标签（`...DSML...calls>`），不触碰 `invoke` / `parameter`，因此被截断的调用仍保留载荷。
  - 流式过滤器 `_clean_block()` 在解析不到调用时改为剥离信封；`agent_loop` 在 `has_dsml_tool_calls(text)` 为真但没有调用时同样剥离，让空回答兜底接手。
  - 三个包裹标签正则同时接受 `tool_calls` 与 DeepSeek 偶发的裸 `calls` 写法。
- **验证**：`extract_dsml_tool_calls` 仍能解析正常调用；空信封经流式过滤后只剩内部空白；普通文本不受影响。
- **上游状态**：1.7.7 未包含此修复，合并上游时若该文件冲突，保留本改动。

## 2. 源码构建失败时把 npm 输出写进日志

- **提交**：见 `git log --grep="npm run build output"`
- **文件**：`deeptutor/runtime/launcher.py`
- **症状**（2026-12-15）：源码模式下 `npm run build` 失败，`launcher.log` 里只有一行 `npm run build failed (exit N)`，没有任何 npm 输出；分离启动的工作进程没有自己的控制台，错误无从查起。
- **改法**：构建改为捕获 stdout/stderr，结束后把末尾 150 行以 `build` 前缀写入日志。
- **副作用**：前台启动时不再实时滚动构建进度，改为构建结束后一次性输出。
- **注意**：该文件不属于前端构建指纹（指纹只覆盖 `web/` 与 `deeptutor/__version__.py`），改动它不会触发重新构建。

## 未迁移的旧补丁

- **按已覆盖来源判分（#2366）**：上游 1.7.7 已实现且更完整，本仓库不再携带。
- **输出预算 8192**：上游 1.7.3 已吸收，本仓库不再携带。
