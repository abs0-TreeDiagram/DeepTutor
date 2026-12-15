# DeepTutor 改造事项跟踪

长期文件，随 `abs0-dev` 分支一起提交与推送。记录待改造事项、调查结论、需求对齐结果与实施进度。

- 代码仓库：`D:\DeepTutor-abs0`（fork 自 HKUDS/DeepTutor，分支 `abs0-dev`，基线 v1.7.7）
- 数据：`D:\DeepTutor\data`；备份：`D:\DeepTutor-data-backup-20261215`
- 改动记录：`MODIFICATIONS.md`（随提交维护）

## 工作规则（2026-12-15 用户约定）

1. 一项改造若**实现与测试都不会中断当前 DeepTutor 服务**，在用户提出后立即动手改并测试。
2. 若会中断服务（例如改动 `web/` 源码导致前端需重新构建、重启进程），则**暂存**，只做不中断服务的调查与需求对齐（向用户提问）。
3. 暂存事项在用户明确下令后才开始实施。
4. 判断依据：`web/` 下任何源码改动都会使启动器的构建指纹失效，下次启动触发 5–10 分钟前端重建，期间服务不可用；`deeptutor/` 下纯 Python 改动在可编辑安装下即时生效，但若需重启进程才算中断。

## 事项总览

| # | 事项 | 是否中断服务 | 状态 |
|---|---|---|---|
| 1 | 阅读器：去掉 agent 操控页面跳转 | — | 已结案：现有开关即可满足，无需改代码 |
| 2 | AI 生成时强制锁定在最新位置，无法从头阅读 | 是（前端改动） | 现象、机制、方案均已确认；暂存，等用户下令后实施 |
| 3 | 精通之路 Profile / Preference 机制 | — | 调查完成，设计已讲解；等待用户提出改造方向 |
| 4 | 取消精通之路复习到期时打开新会话自动发送复习文案 | 是（前端改动） | 已调查并记录；取消方式与范围待用户确认 |

---

## 事项 1：阅读器禁止 agent 跳转页面（已结案）

**结论**：阅读器工具栏已有「跟随助手 / Follow the assistant」开关，关闭后 agent 的 `reader_goto` 与回合末兜底跳转都被跳过，用户自己点击回答中的引用仍能跳转。用户已核对该开关存在，需求由开关满足，不做代码改动。

**链路（备查）**

1. 后端工具 `reader_goto`（`deeptutor/capabilities/reading/tools.py:408`）在工具结果 metadata 里发出 `reader_action: "goto"` 与 `locator`。
2. 前端 `web/lib/reading-reader-action.ts` 的 `forwardReaderAction()` 把 metadata 转成 DOM 事件 `dt:reader-action`，并在 `done` 事件时发 `dt:reader-turn-end`（带 `moved` 标记）。
3. `web/components/reading/ReaderPane.tsx` 监听 `READER_ACTION_EVENT`（第 675–700 行）与 `READER_TURN_END_EVENT`（第 714–732 行），两处跳转都受 `autoJump` 控制；用户点击引用（第 745 行起）不受控制。
4. 开关状态存于 localStorage `dt.reader.autoJump`（第 91、244 行），工具栏入口在第 946–955 行，移动端在第 1135–1145 行。

**遗留说明**：关闭开关后模型仍会调用 `reader_goto`，工具调用记录仍出现在对话里。这是后端行为，本次未改动。

---

## 事项 2：生成时强制锁定在最新位置

**需求**：AI 正在生成时，对话界面强制锁定在最新位置，输出结束前无法从头阅读。

**现象（2026-12-15 用户确认）**：精通之路对话界面中，向上滚动离开底部后，只要 AI 产生新内容，视图立刻被拉回底部，与离底部多远无关。用户推测其他对话界面同样如此，尚未逐一核对。

**机制**（`web/hooks/useChatAutoScroll.ts`，主聊天、精通之路、伴读面板、Partner 共用）

写入点，即会移动滚动位置或重新开启跟随的代码：

1. `pinToBottom()`（`scrollTop = scrollHeight`）有两处调用：`useLayoutEffect`（消息数、最后一条内容、事件数、输入框高度变化时）与 `ResizeObserver` / `MutationObserver` 触发的 `schedule()`。两处都受 `shouldAutoScrollRef` 保护。
2. `handleScroll` 在距底部不足 80px 时把 `shouldAutoScrollRef` 置真。
3. 各调用方显式置真：
   - `MasteryStudy.tsx:315-320`：`state.isStreaming` 由假变真时置真，并直接写 `scrollTop = scrollHeight`。
   - `MasteryStudy.tsx:495 / 522`：回答答题卡、跳过答题卡时置真。
   - `ChatWorkspace.tsx:1264-1271`：出现待用户处理的卡片（`awaitingUserCard`）时置真并滚到底。
   - `ChatWorkspace.tsx:1344 / 2310 / 2421 / 2451 / 2472`：打开会话、发送消息、确认研究大纲、回答或跳过精通之路卡片时置真。

释放点，即会停止跟随的操作：滚轮向上、触摸下拉、键盘上 / PageUp / Home / Shift+空格、点击 `button,a,summary,[role=button]`，以及 `handleScroll` 中 `scrollTop < expected - 4` 判定。

**分析**

`pinToBottom` 的两处调用都受 `shouldAutoScrollRef` 保护，因此跨任意距离的拉回只可能来自两条路径。

第一条是显式置真。`MasteryStudy.tsx:315-320` 在 `state.isStreaming` 由假变真时无条件置真并直接写 `scrollTop`，不看用户当前离底部多远。若一次学习者操作在后端产生多个回合，或回合中途因答题卡、追问而暂停后恢复，`isStreaming` 会多次翻转，每次翻转都会把视图拉回底部。`ChatWorkspace.tsx:1264-1271` 对待处理卡片做同样的事。

第二条是释放判定失效。`handleScroll` 的释放依赖 `positionRef` 记录的基准位置，而该基准由 `schedule()` 在每帧 rAF 中用当前 `scrollTop` 刷新。流式生成期间内容持续增长、rAF 持续触发，拖动滚动条产生的滚动事件可能落在基准已被刷新之后，`scrollTop < expected - 4` 不成立，释放失败。这条路径影响滚动条拖动与点击滚动条轨道；滚轮、键盘、触摸有独立监听，不受影响。

当前无法在不重建前端的前提下确认用户实际命中的是哪一条，两条路径的修复互不冲突。

**修复方向（待确认后实施）**

A. 释放判定改为基于是否离开底部区域：跟随状态下收到滚动事件且距底部超过阈值即释放，不再依赖基准位置比较。阈值需大于流式增长造成的瞬时偏差。

B. 显式置真收敛为用户主动行为：发送消息、回答或跳过卡片、点击「跳到最新」。移除 `isStreaming` 翻转与 `awaitingUserCard` 触发的无条件置真；待处理卡片出现时改为在导航条提示，不移动视图。

C. 为滚动条拖动补一条显式释放：指针按下落在滚动容器自身（滚动条区域）时释放。

**已确认的决策（2026-12-15 用户确认）**

1. 实施时机：暂不实施，等用户下次明确下令。实施需重建前端并重启服务，约 5–10 分钟不可用。
2. 待回答卡片出现时不再强制滚动，改为在导航条提示，由用户决定是否点「跳到最新」。
3. 向上滚动后一直保持位置，直到用户点击「跳到最新」或发送新消息；取消「距底部不足 80px 自动恢复跟随」。
4. 改动落在共用 hook 上，主聊天、伴读面板、Partner 等界面同时生效。

按上述决策，修复方向 A、B、C 全部采纳，其中 B 的显式置真范围收敛为：发送消息、回答或跳过卡片、点击「跳到最新」。

---

## 事项 3：精通之路 Profile / Preference 机制

**状态**：调查完成，等待用户提出改造方向。设计说明见本节。

### 三层结构

`LearnerProfile`（`deeptutor/learning/models.py:658`）挂在每条精通之路的进度对象上，包含三组性质不同的字段：

| 组 | 字段 | 含义 | 写入方式 |
|---|---|---|---|
| 入门问答 | `prior_knowledge`、`target_level`、`time_budget`、`preferences`、`notes` | 自由文本，回答「已会什么／想到什么程度／有多少时间／想怎么教／其他」 | 工具 `mastery_profile` 整段写入 |
| 顺序策略 | `teaching_strategy` | `probe_first`（先探测）或 `teach_first`（先讲解） | 同上，枚举校验 |
| 教学反馈 | `teaching_preferences`（≤6 条）、`teaching_observations`（≤12 条） | 键值化的偏好与「某个知识点上哪种讲法有效/无效」的观察 | `mastery_profile` 的 `teaching_updates` |

### 入门问答这一层

- 全部为自由文本，不做枚举。设计意图是「两周，每天晚上一小时」这类回答比让用户选枚举更有用（`models.py:667-671`）。
- 写入是**合并而非替换**（`deeptutor/learning/service.py:2242-2347`）：只改动调用方点名的字段，未提及的字段保留原值。理由是入门不是一次性事件，几个月后「我时间变少了」应能只改一项而不清空其他项。
- 删除需要单独操作：`clear_fields` 必须附带 `clear_request`，且该字符串必须是**当前这条学习者消息的逐字引用**；同时要求带上路径当前的 `expected_revision` 做乐观锁，防止并发覆盖。
- 全部为空时 `intake_needed` 为真，模型收到 `intake_instruction` 去提问。

### 教学反馈这一层（`deeptutor/learning/teaching.py`）

这是与入门问答不同的一套机制，约束严格得多：

- **偏好**（`kind="preference"`）：必须有 `basis="learner_report"`，即学习者明确提出过；`evidence` 必须是当前学习者消息里的逐字引用，由 `_evidence_matches()` 归一化后做子串匹配（`teaching.py:22-28`）；不允许带知识点或效果字段。
- **观察**（`kind="observation"`）：必须绑定 `knowledge_point_id`，且该知识点必须属于当前路径的大纲（`apply_teaching_updates` 第 114-115 行校验）；可带 `strategy` 与 `outcome`（`helped`/`not_helped`/`unknown`），但一旦给出非 `unknown` 的结果，就要求同时给出策略与学习者原话。
- 单批 1–6 条操作，同一键每批只能出现一次；总量上限 6 条偏好、12 条观察，超限要求先删旧条目。
- 观察**不授予掌握度**。`TEACHING_GUIDANCE` 明确写着教学反馈只调整讲法，不影响模式授权、来源可信度、待答题目身份与掌握度判定。
- 每条记录都带 `session_id`、`turn_id`、`updated_at`，可追溯是哪一轮写的。

### 模型如何读到它们

不是构建时注入一次，而是**每一轮**由 `mastery_status` 返回（`deeptutor/capabilities/mastery/tools.py:657-695`）。设计理由写在注释里：只在生成大纲时给一次，到第三十个知识点就会被忘掉。

返回内容包含：

- 六个入门字段原样；
- `teaching_guidance()` 的产物（`teaching.py:172-206`）：全部偏好；观察默认只给**当前知识点**的最近 3 条（`include_history=True` 时给全部，按 `updated_at` 倒序）；`teaching_focus` 针对当前知识点；外加两段固定指令 `TEACHING_FOCUS_INSTRUCTION` 与 `TEACHING_GUIDANCE`。
- 系统提示（`capabilities/mastery/prompts/zh/mastery_loop.yaml:145`）要求把它当常驻上下文直接照做，不要复述给学习者听。

### 与记忆系统的关系

`capabilities/mastery/history.py` 把 `mastery_profile` 映射到 `learner_profile`，属于跨会话可召回的历史字段。`TEACHING_GUIDANCE` 要求「新的路径偏好优先于冲突的历史摘要与旧风格笔记」，即路径内的偏好压过长期记忆。

### 已知的可改造点（供后续讨论）

- 偏好与观察的条数上限（6 / 12）是否合适。
- 观察默认只暴露当前知识点的最近 3 条，跨知识点经验是否需要更宽的窗口。
- 入门问答的五个自由文本字段没有结构化约束，模型写入时容易产生残句或重复（本机数据库中已出现过需要人工清理的情况）。
- `teaching_preferences` 与入门字段 `preferences` 语义重叠：前者是键值化的显式请求，后者是自由文本描述，两者可能冲突。

---

## 事项 4：取消复习到期时打开新会话自动发送复习文案

**需求**：精通之路复习到期时，打开新会话会自动发送一条复习文案消息，取消这个功能。

**链路**（全部在前端，后端不参与发送）

写入点，即把复习开场文案存进待发送槽位的地方，槽位键为 `mastery_opening:<复习会话路由>`：

1. `web/app/(workspace)/learning/mastery/[pathId]/page.tsx:389-398`：`ReviewTrail` 的「开始复习」按钮。
2. 同一文件 `:590-602`：页面顶部的「下一步」入口，当 `topic.next.action === "review"`（即复习到期）时写入。
3. `web/components/space/learning/TopicAtlas.tsx:89-99`：到期复习卡片，取前 5 条 `review.due` 的知识点名。
4. `web/components/learning/LearningDashboard.tsx:88` 与 `web/features/ui-layout/classic/ClassicLearningDashboard.tsx:130`：学习看板上的到期复习入口。

文案由 `web/lib/mastery-mode.ts:96-114` 的 `masteryOpeningMessage()` 生成：有点名时为「Let's review what is due today: {{items}}.」，无点名时为「Let's review what I have already learned.」。

消费点：`web/hooks/useMasteryOpening.ts:34-48`。会话就绪、无消息、未在加载时取出槽位内容并直接 `submit()` 发送，成功后用 `openingSentRef` 锁定，避免重复发送。

**关键发现**

`useMasteryOpening.ts:40-42` 的取值是「槽位内容优先，否则回落到 `masteryOpeningMessage(sessionMode, t)`」。因此只要新会话以 review 模式打开，即使没有任何入口写过槽位，也会自动发送那句兜底文案「Let's review what I have already learned.」。取消时必须连这条回落一起处理，只清槽位不够。

同一机制也作用于 outline 模式，打开大纲会话会自动发送「Use the materials I chose and design the outline for this goal with me.」。

主聊天里的精通之路跳转卡片（`web/components/chat/home/MasteryHandoffCard.tsx:117`）走的是另一条路径：它写入 `mastery_path` 槽位，由 `MasteryStudy.tsx:387-398` 取出后填进输入框，不自动发送。后端 `deeptutor/tools/mastery_nav.py` 只提供 `opening_message` 文本，不触发发送。

**可选的取消方式（待确认）**

A. 保留文案，只取消自动发送：改为填入输入框，由用户决定是否发送或修改。

B. 完全不产生文案：复习会话打开即空会话，用户自行输入。

**待确认**

1. 采用 A 还是 B。
2. 范围：只改 review 模式，还是连 outline 模式的自动发送一并取消。
3. 五个写入点是否全部取消，或保留某个入口（例如页面顶部的「下一步」按钮）继续自动发送。
4. 取消后，到期复习的入口按钮是否需要相应调整文案或提示。

**实施影响**：改动位于 `web/`，需重建前端并重启服务，约 5–10 分钟不可用；`web/tests/mastery-opening.spec.tsx` 与 `web/tests/mastery-mode.test.ts` 覆盖了现有行为，改动后需同步更新。

---

## 进度记录

- 2026-12-15：建立本文件。完成事项 1、2、3 的只读调查；未改动任何代码，服务未中断。
- 2026-12-15：事项 1 结案（现有开关满足需求）。事项 2 现象经用户确认，机制已定位到两条路径，修复方向待确认。本文件由 `D:\BaiduSyncdisk\助手\DeepTutor改造事项.md` 迁入仓库根目录。
- 2026-12-15：事项 2 的四项决策已确认（暂不实施、卡片只提示不滚动、离开底部后一直保持直到主动恢复、全部对话界面生效），修复方向 A/B/C 全部采纳。
- 2026-12-15：新增事项 4（取消复习到期时打开新会话自动发送复习文案），完成只读调查并记录链路与待确认问题；未改动代码，服务未中断。
