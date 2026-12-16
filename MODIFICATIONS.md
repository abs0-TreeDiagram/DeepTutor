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

## 3. 学习看板的到期复习卡片不再自动发送开场文案

- **提交**：见 `git log --grep="due-review card"`
- **文件**：`web/lib/mastery-mode.ts`、`web/hooks/useMasteryOpening.ts`、`web/components/learning/LearningDashboard.tsx`、`web/features/ui-layout/classic/ClassicLearningDashboard.tsx`、`web/tests/mastery-opening.spec.tsx`
- **症状**（2026-12-15）：在学习看板「该做的事」里点击到期复习卡片，打开的复习会话会自动发出一条「我们来复习今天到期的这几项：…」，学习者无法先看会话再决定说什么。
- **改法**：
  - `mastery-mode.ts` 新增哨兵常量 `NO_OPENING`（以 NUL 开头，不会与任何可输入文本相同，且能通过槽位的 `trim()`）。
  - 两套布局的到期复习卡片改为写入哨兵而不是文案，`href` 仍是 review 模式，会话行为不变。
  - `useMasteryOpening` 取出槽位后若等于哨兵，只锁存 `openingSentRef`，不提交、也不回落到 `masteryOpeningMessage(sessionMode, t)` 的兜底文案。
- **为什么用哨兵而不是关掉 review 的兜底回落**：其余三个复习入口（精通之路总览页到期横幅、详情页顶部「下一步」、复习计划「开始复习」）仍需自动发送，兜底回落必须保留；哨兵把「静默打开」限定在这两张卡片上。
- **验证**：`vitest run tests/mastery-opening.spec.tsx` 15 项通过（新增「哨兵槽位不发送」一项）；`node ./scripts/typecheck.mjs` 通过；改动文件 eslint 通过。`run-node-tests.mjs` 有 1 项既有失败（`Notebook uses the Prism palette for every saved theme`），在未改动的源码上同样失败，与本次改动无关。
- **上游状态**：上游 1.7.7 无此改动。合并上游时若这两个看板文件冲突，保留本改动。

## 4. 让笔记配色测试兼容 Windows 换行

在 Windows 上检出仓库时，Git 可能把样式表的换行符转为 CRLF。`web/tests/code-block-themes.test.ts` 读取文件后统一换行符，仍逐一核对所有主题的选择器、背景色和文字色。网页样式未改动。

在 `web/` 运行 `npm run test:node`，1,538 项全部通过。提交可用 `git log --grep="Prism palettes"` 查找。

## 5. 精通之路由学习者决定何时讲解、练习和确认掌握

进入新知识点时，导师先询问学习方式。答错或部分正确时，导师等学习者选择讲解或继续。答对后只报告进度，按当前模式继续。规则在中英文提示词中维护，题卡解析照常显示。看板打开辅导时只指定知识点。

新大纲默认使用记忆型和操作型考核。每个知识点按内容设置 1～5 题，漏填时按 3 题处理。掌握门槛保留 0.9，旧课程沿用原评分规则。通过对话调整题量时，先预览再提交，新的题量从下一次独立作答起生效。

对话工具 `mastery_override` 和网页共用确认与撤销逻辑。确认时按连续答对直至达标计算进度和复习时间，真实作答、正确率和学习日历保持不变。撤销后保留真实复习的影响。实现细节和验收步骤见 [改造计划](MODIFICATION_PLAN.md#事项-3-精通之路的教学与考核)。

本次后端回归通过 2,261 项。缺少 FFmpeg，跳过 1 项音频封装测试。前端 `npm run check:fast` 通过，含 1,538 项 Node 测试和 1,930 项组件测试。生产构建完成后，已核对启动器的构建指纹，并通过本机临时服务验证详情页、会话页和静态脚本均可加载。提交可用 `git log --grep="learner control"` 查找。

## 6. 精通之路支持归档课程并暂停复习提醒

在课程详情页的「更多操作」中选择「归档课程」。已归档课程从学习看板、课程推荐、侧栏和日历的待复习项目中移除。打开「精通之路 → 已归档」仍可查阅课程与历史对话，点击「恢复课程」后继续按原到期日安排复习。

归档沿用课程已有的状态字段，不需要迁移学习数据。课程的掌握度、学习足迹、待答题和会话设置均保留。状态切换由 `deeptutor/learning/storage.py` 统一处理，课程接口和导师工具共同检查归档状态。实现与验收见 [改造计划](MODIFICATION_PLAN.md#事项-5-归档精通之路并暂停复习提醒)。

后端回归通过 2,441 项。缺少 FFmpeg，跳过 1 项音频封装测试。前端 `npm run check:fast` 通过，含 1,538 项 Node 测试和 1,945 项组件测试。生产构建已通过启动器校验，并在 Edge 中验证了归档、查阅历史和恢复。提交可用 `git log --grep="archive courses"` 查找。

## 7. 建课时不提前询问讲解与练习的顺序

导师在建课时只补问影响大纲的信息，仍可记录学习者主动提出的偏好。等正式开始新知识点时，再询问「直接做题」还是「先做讲解」。已指定方式时直接继续。

中英文提示词和工具说明已同步更新。1,001 项相关测试通过，并在独立临时库中验证了建课、改纲和模式切换。后端下次启动生效，无需重建前端。详见 [改造计划第 3.8 节](MODIFICATION_PLAN.md#38-建课时不提前询问先讲还是直接做题)。

## 未迁移的旧补丁

- **按已覆盖来源判分（#2366）**：上游 1.7.7 已实现且更完整，本仓库不再携带。
- **输出预算 8192**：上游 1.7.3 已吸收，本仓库不再携带。
