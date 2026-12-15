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
| 2 | AI 生成时强制锁定在最新位置，无法从头阅读 | — | 已结案：核实为 v1.7.4 行为，当前版本已变，无需改动 |
| 3 | 精通之路的教学规范、答题容量与自主确认掌握 | 是，启用时需重启后端并重建前端 | 已实现并完成生产构建，变更和验证见 3.1～3.6。下次启动生效。 |
| 4 | 取消精通之路复习到期时打开新会话自动发送复习文案 | 是（前端改动） | 已提交，事项 3 的生产构建已包含此改动。 |
| 5 | 归档精通之路并暂停该课程的复习提醒 | 是，需重建前端并重启后端 | 已实现，生产构建和两套布局的浏览器验证均已完成。下次启动生效。 |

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

**状态**：已结案（2026-12-15）。核实后确认当前版本的行为已符合预期，不做改动。

**核实过程**

1. 运行中的前端与当前源码一致。按启动器的算法重算构建指纹（`DEEPTUTOR_NEXT_DIST_DIR=.next-deeptutor`、`NEXT_PUBLIC_API_BASE=http://127.0.0.1:8001`、`NEXT_PUBLIC_AUTH_ENABLED=false`），结果与 `web/.next-deeptutor/.deeptutor-build.json` 记录的 `4e756397…` 完全相同。因此对源码的判断等于对运行中界面的判断。

2. 共用 hook `web/hooks/useChatAutoScroll.ts` 自 v1.7.4 起没有任何改动（`git diff v1.7.4 HEAD` 为空），行为变化不在 hook 里。

3. 变化在 `MasteryStudy.tsx` 自己的滚动事件处理。v1.7.4 的 `onScroll` 在流式期间只允许重新开启跟随、绝不允许释放：距底部不足 80px 时置真，否则只有 `!state.isStreaming` 时才调用共用 handler。当前版本改为 `onScroll={handleMessagesScroll}`，共用 handler 无条件生效，滚动事件可以在生成期间释放钉底。

**结论**：此前描述的「一有新内容就被拉回」对应 v1.7.4 的行为；v1.7.7 起精通之路与其他对话界面一致，生成期间可以离开底部阅读。事项关闭，不再实施。

---

## 事项 3 精通之路的教学与考核

**状态**　2026-12-15 已实现。教学规则随源码加载，课程例外沿用现有档案。无需迁移学习数据。

学习者决定何时听讲、练习和确认掌握。导师负责解释、出题和指出理解中的遗漏，程序负责记录、评分和排期。下一步明确时直接继续，需要学习者选择时停下来。保留官方题卡、复习策略和 0.9 的定量掌握门槛。

### 3.1 跨课程的教学规范

教学方式按 **本轮明确要求 > 当前路径的明确偏好 > 本仓库通用规范 > 官方默认行为** 执行。教学偏好不能改变评分、资料可信度或操作权限。

| 场景 | 导师的默认行为 |
|---|---|
| 首次进入知识点 | 询问「直接做题」还是「先做讲解」，等学习者选择。已经点明方式、听过讲解后继续追问或回到待答题时，沿用此前选择。 |
| 回答正确 | 对该题只写 `正确。当前进度 0.8/0.9`，用刚评知识点的实际掌握度和门槛替换示例数字。不分析、猜测或称赞作答过程。同一回复直接继续下一步，遇到新知识点则询问学习方式。 |
| 回答错误或部分正确 | 语气柔和。若推测了错因，必须请学习者确认。询问「讲解此题」还是「继续下一题」，在收到选择前不点评、不展开讲解、不出新题。已掌握知识点的复习答错也按此处理。 |
| 学习者主动提问或质疑判分 | 先给核心判断，再说明必要依据。保留待答题，不复述原问题，不将讨论当成作答。 |
| 引用资料 | 需要出处时直接给教材名、页码或式号。省略「幻灯片只给公式，以下是我的推导」一类套话，保留对资料内容与推断的区分。 |
| 系统讲授新知识 | 从背景和核心直觉入手，说明必要概念，再介绍公式的动机、符号含义与推导，最后用简单数值例子走完计算。新符号和式子应讲清含义或给出可核对的位置。局部追问只解释相应疑点。 |

选择可以用 `ask_user`（保留「其他」输入），也可以在正文中提问并结束本轮。无需新增按钮、等待状态、选择记录表或 `ask_first` 枚举。题卡原有的答案、解析和高亮照常显示，以上约束针对导师消息。正式测验继续通过 `mastery_quiz` 登记。

批改后先看本次结果，再看知识点是否已掌握。未判定或需要澄清时保留原题，仅请学习者补充必要信息。组合题只反馈本次新判定的子题，逐题使用所属知识点的数据。有错题时先等待选择，未答子题继续保留，不重复计分。自动继续须遵守当前学习或复习模式，不能因出现到期提醒就擅自切换模式。

### 3.2 提示词与工具指令的修改位置

以下后端路径均相对 `deeptutor/`。教学规范只在中英文提示词中各维护一份，程序返回当前事实和操作限制，回复措辞交给模型。

| 修改位置 | 具体改动 |
|---|---|
| `capabilities/mastery/prompts/{zh,en}/mastery_loop.yaml` | 新增同名的 `learner_style` 段。同步清理 `general`、`loop.system`、`playbook` 中要求先测或先教、立即讲错题、必须多题才能达标、只能暂缓或修题的绝对表述。说明正式考核与询问学习方式的区别。 |
| `capabilities/mastery/pipeline.py` 与同目录的 `loop.py` | `foundation_blocks()` 与 `_load_playbook()` 都加载该段。两条入口保留原有的模式、资料、语言和题卡约束。 |
| `learning/policy.py`、`learning/teaching.py` | 保留 `next_objective()` 的选点顺序和现有动作值。将 `probe` 和 `teach` 解释为备选动作，`next.reason` 只说明考核状态。`new` 表示尚无相应考核记录，导师要结合对话与 `learning_stages` 判断是否已讲过。按 3.1 更新 `TEACHING_GUIDANCE` 和 `TEACHING_FOCUS_INSTRUCTION`。 |
| `capabilities/mastery/tools.py` | 清理 `mastery_grade`、`_grade_group`、`GROUP_REPLY_INSTRUCTION`、`mastery_assess` 和 `_assess_next_move` 中强制点评、讲解、追问缺项或出题的指令。保留缺项、补答题号和计分限制。给组合题各子项及定性评估的最终结果补齐本知识点的 `threshold`，不借用 `next.threshold`。 |
| `capabilities/mastery/loop.py` 与同目录的 `tools.py` | 题卡由 `services/session/turns/learning_adapter.py` 提前批改，`_grade_seed()` 的单题和组题分支也要同步清理。保留防重复评分和防止无反馈出题的检查，将 `_comment_on_grade_first` 触发的重试改为遵循教学规范，进度行即满足反馈要求。 |
| `capabilities/mastery/snapshot.py` 与同目录的 `history.py` | 核对完整状态、每轮精简状态和历史回放。精简时保留必要的容量与判分数据，历史指令不得替代本轮状态。 |

通用规范随源码维护，关闭长期记忆也生效。沿用 `mastery_profile` 保存课程例外。一次「先讲解」只作用于当前知识点，只有明确要求长期改变顺序才写入路径档案。旧档案中仅有默认值 `probe_first` 时，仍要询问学习方式。保留原档案与长期记忆，不新建账户级偏好表，不复制或批量删除六条偏好，也不预填新档案，以免跳过首次需求询问。

### 3.3 大纲与答题容量

新建、追加和实质性改写的知识点默认只用记忆型（`memory`）和操作型（`procedure`）。这两类按答题得分判定掌握，以下称为定量考核。用判断、选择、短答、计算和情境分析考查理解，保留概念、原理、证明和设计思想的教学深度。

学习者主动表达理解时，导师指出推理中的错误、遗漏与适用条件，不自动将讨论送评，不要求复述才能继续。旧课程中的概念型（`concept`）和设计型（`design`）仍可读取，保留按解释内容判断是否通过的定性评估工具。学习者希望免测时可按 3.5 自主确认，无需批量转换旧课程。

**答题容量** `assessment_capacity` 记为 N，取 1～5 的整数。导师在拟定大纲时，按充分覆盖关键内容所需的互不重复的题量确定 N。简单辨认可以只需 1 题，主成分分析可以用 4 题分别检查中心化、协方差矩阵、主成分选取和投影计算。超过 5 题优先考虑拆分。N 表示一次顺利通过所需的最低独立作答次数，答错后可以继续练习。由导师结合对话针对薄弱处出题，不另建考点追踪或定向补考系统。

| 环节 | 实现方案 |
|---|---|
| 数据与校验 | 在 `learning/models.py` 的 `KnowledgePoint` 及 `api/routers/mastery_path.py` 的 `KnowledgePointInput` 增加可空字段。新建定量知识点漏填容量时按 3 处理。显式提交的容量必须为 1～5 的整数，否则指出具体知识点并拒绝保存。旧记录缺字段保留为空，定性考核不使用容量。 |
| 对话建纲 | 同步 `mastery_build`、`mastery_revise` 的参数、示例、报错提示和 `_parse_modules_with_refs()`、`_revise_points()`。新点显式给出类型和容量，新增项缺类型时默认 `memory`，移除默认为 `concept` 的分支。 |
| 其他建纲入口 | 更新 `learning/prompts/{zh,en}.yaml` 中 `topic` 和 `notebook` 的规则与示例。`learning/topic_generation.py` 的 `materialize_modules()` 和路由中的章节导入、笔记建纲采用相同默认值。阅读器复用笔记建纲。保留显式传入的旧类型，编辑旧点时未传字段沿用原值。 |
| 通过对话改容量 | 扩展 `mastery_revise` 的单模块与批量参数，增加 `set_capacity`，每项包含知识点 ID 和新容量。只在学习者要求时修改。学习中提出调整时沿用 `mastery_mode` 切换到大纲模式，预览改前和改后题量，提交成功后回到原模式。同一点不能同时改容量和删除或重写。 |
| 保存与展示 | 在 `learning/policy.py` 的 `map_summary()`、`NextStep`、`objective_report()` 及修订、批改回执中传递容量。导师展示大纲时给出各点容量和模块预计题量。总数只加已知容量，含旧制或定性点时注明是小计。 |
| 网页大纲 | 更新 `web/lib/learning-api.ts` 的输入、大纲与详情类型。在 `web/components/space/learning/` 的 `ModuleOutline.tsx`、`StudyOutline.tsx` 展示题量。`RouteDraftEditor.tsx` 的新增模块与新增知识点都采用新默认值，`EditTopicRouteDialog.tsx` 的 `topicDraft()` 显式带回容量。核对重排和保存，防止编辑其他字段时丢失容量。 |

只改容量时，在 `_plan_module_revision()` 中按原 ID 更新副本，不走会生成新 ID 的 `rewrite`。容量不参与 `_objective_fingerprint()`。`LearningService._replace_module_set()` 对预览、提交与网页保存执行同一规则，保留作答、待答题、先修关系、来源、原图要求和复习日期。预览后路径版本变化时重新预览。

### 3.4 定量评分与旧课程兼容

在 `learning/mastery.py` 扩展 `compute_mastery`。`learning/service.py` 的 `calculate_mastery()`、`learning/policy.py` 的 `gate_was_cleared()` 和作废后的重算共用同一算法。保留定量门槛 `0.9`，复习间隔和目标记忆率仍由原调度器决定。

1. 按作答顺序读取有效独立作答，答对计 1，部分正确计 0.5，答错计 0。沿用 `independent_outcomes()` 对作废、辅助和补答的判定。未评分、未回答、跳过及重复提交不增加次数。组合题按所属知识点分别计分，整组不另加分。
2. 取最近 N 次，实际取到 k 次。若 k 为 0，掌握度为 0。否则从原权重序列 `[0.5, 0.7, 0.85, 0.95, 1.0]` 取末尾 k 项，按从旧到新的顺序计算加权平均分，即各次得分与权重乘积之和除以权重之和。
3. 用 `k/N` 作为题量不足时的分数上限，掌握度取加权平均分与该上限中的较小值。满足 `k = N` 且未舍入的掌握度至少为 0.9 时通过数值要求，仍须满足已有的原图任务要求。仅显示时保留至多三位小数。
4. 知识点一旦通过，之后复习答错会改变当前分数和复习日期，保留已通过状态。若通过所依赖的作答被作废或更正，按有效记录重新判定。

**兼容规则**　旧课程中未设置容量的定量知识点继续采用最近五次作答计分，前两次上限分别为 0.5、0.8。只有新建时才补默认容量 3。学习者改容量后，从下一次独立作答起按新 N 选取最近记录，可以计入此前的有效作答。修改当下保留原分数和通过状态。

在 `QuizAttempt` 中保存作答时适用的容量。历史判定按每次作答当时的规则检查是否曾通过，缺字段按旧算法处理。修题时保留当时容量。旧课程仅打开或重排时不重算成绩。

| 验收示例 | 应得结果 |
|---|---|
| N 为 1，先错后对 | 第二次得 1.0，第一次错误已离开计分范围。 |
| N 为 3，连续答对 | 依次显示 0.333、0.667、1.0，第三次通过。 |
| N 为 5，一错四对 | 得 0.875，尚未通过。再答对一次后得 1.0。 |
| N 为 5，第一次部分正确，随后四次答对 | 原始分为 0.9375，达到门槛。须按加权分判断，不能简单改为检查连对次数。 |
| 旧定量点未设容量，连续答对 | 仍显示 0.5、0.8、1.0。 |

### 3.5 自主确认掌握与复习

学习者可在知识点详情点击「我已经掌握，直接放行」，也可以对导师说「请将中心化和协方差矩阵标记为已掌握」。一次确认产生与**连续答对直至达标**相同的进度和复习安排。需要恢复时，在详情中点击「撤销确认」或直接请导师撤销。

**对话入口**　新增 `mastery_override`，支持 `confirm` 和 `revoke`。一次接收当前路径内一个或多个知识点 ID、当前路径版本 `expected_revision` 与本轮请求原文。`loop.py` 从真实会话注入路径、本轮消息、会话和回合 ID。导师判断意图，工具校验原文确实出自本轮、目标属于当前路径且版本有效。仅凭「以前学过」不改进度，「先跳过」沿用 `mastery_defer_objective`。只有明确要求标记或撤销时才操作，不根据课程重叠自行推断。

在 `modules/manifests/mastery.json` 的工具清单与能力声明、`capabilities/mastery/tools.py` 的 `MASTERY_TOOL_NAMES` 和工具类列表、`tools/mastery_tool.py` 的导出中登记。核对 `capabilities/mastery/mode.py` 中的模式权限。导师工具与网页 `/topics/{path_id}/objectives/{kp_id}/override` 共用服务方法，导师不回调会取消活动回合的网页写接口。

**确认流程**　由 `learning/service.py` 在同一次 `LearningStore.mutate()` 中完成。单点接口复用批量逻辑，整批校验通过后才写入。

1. 按 ID 去重，已掌握项保持原排期，不重复确认。先核对 `pending_question` 与当前题卡。已提交的答案先批改，混合题组仍有目标以外的待答题时保留整组、说明冲突且整批不写入。其余情况下只关闭本次目标的未答题，不计错、不加分，同时清除目标的暂缓标记。
2. 复制该点有效独立作答序列，每次追加一个 1，复用 3.4 的评分函数，每次检查是否达标，达到即停。新算法最多追加 N 次，旧算法最多 5 次。例如 N 为 3 且已有两次连续答对时，只需模拟一次。按实际达标值显示，无须强写 1.0。
3. 扩展 `LearnerMasteryOverride`，记录确认时间、当时容量、模拟次数及其在该点作答和排期记录中的位置。用相邻真实记录的稳定标识定位，修题删除该记录时同步调整位置。只在计算时插入这批结果，后续真实作答排在其后。沿用 `mastery_source=learner` 区分来源，保留 `mastery_levels` 和 `is_assessed_mastered()` 的真实考核含义。
4. 通过 `learning/review_strategy.py` 的 `scheduler_for_progress()` 取得该路径的调度器，沿用已有复习状态，缺失时按目标记忆率初始化。每次模拟答对都以确认时刻和满分质量调用 `schedule_review()`，整批结束后调用 `build_review_queue()`。同一时刻的连续练习沿用原调度规则。默认记忆题初始化后即到期，因此必须完成模拟答对的调度步骤。
5. 保存后返回每个知识点的处理结果、掌握来源、当前分数、门槛、下次复习时间及最新 `next`。用路径、回合、操作和去重后的目标集合识别同一请求。重试时先核对已提交记录，避免重复模拟或推迟复习。

**历史与撤销**

- `policy.display_mastery()` 合并模拟与真实结果。大纲、批改反馈、知识点详情、`list_progress()` 汇总均使用同一显示分数。模拟记录不写入 `quiz_attempts`、`learning_evidence`、题卡、错题或题库，不增加真实答题数、正确率和学习日历记录。
- 重建复习计划时，在原位置临时展开同一批结果。修题时的 `service.py::_recompute_objective_state`、切换策略时的 `scheduler.py::rebuild_from_evidence` 和外部评估补录的 `assessment.py::_apply_linked_retention` 共用该处理，确保重算与首次执行一致。
- 撤销时移除对应的确认记录，按真实记录重算分数、通过状态和排期。若该点只有模拟记录，撤销时一并删除由此产生的复习任务。若确认后已有真实复习，保留这些记录及其排期影响。已靠真实作答通过的知识点仍为已掌握。旧版手动标记沿用原语义，不追补模拟记录。
- 旧课程的定性考核与原图任务沿用学习者主动放行，单独标注来源。定性考核按一次通过安排复习，有原图要求的知识点只模拟至数值门槛，不生成复述内容或原图考核证明。
- `learning/overrides.py` 在计算时插入模拟记录。同一题号被多次使用时，按确认前最后一次作答定位。外部补录、修题和切换策略按写入顺序重算，调度器保证复习时间不会倒退。旧课程仅有复习状态时，保留确认前的状态，并在修改复习策略或目标记忆率时同步更新，供撤销时使用。

### 3.6 验收与启用

自动化测试使用独立测试库。2026-12-15 已通过源码启动器完成前端生产构建并核对构建指纹。下次以相同配置启动时可复用构建结果，后端启动时加载新提示词。

| 步骤 | 验收条件 |
|---|---|
| 1. 调整教学规范与建纲默认值 | 中英文、导师与普通聊天入口均加载规范。用相同的答题记录分别走题卡和文字作答，检查答对、答错、部分正确、未判定、组合题和复习。核对两种提问方式，确保插入追问能保留原题，题卡解析不变。 |
| 2. 加入容量与动态评分 | 覆盖 N 为 1～5、非法输入、辅助作答、补答、作废、改判和复习后分数下降。验证只改容量的预览不写进度、提交保留 ID、过期预览被拒绝。旧课程读写后原分数、已通过状态和排期不变。 |
| 3. 接入自主确认 | 用固定时钟和同一份初始数据，对比自主确认与真实连续答对后的分数、下一步、复习状态和日期。覆盖已有错题、自定义策略、批量操作、重复请求、跨路径请求、混合待答题和撤销后重算，核对真实统计不增加。 |
| 4. 验证网页与完整流程 | 新建、导入、编辑和重排大纲后容量一致。实际走通「选择学习方式 → 答错后选择 → 继续练习 → 进入下一点 → 自主确认 → 到期复习 → 撤销」。检查刷新后与重新打开会话的结果。 |

后端在仓库根目录运行以下核心测试。`test_mastery_capacity_and_override.py` 另用固定时钟核对确认和真实答对的复习日期，并串联答错、重试、进入下一点、自主确认、重新打开课程、到期复习与撤销。提示词测试检查模型收到的指令和判分信息，尚未用真实模型抽查回复。

```powershell
.\.venv\Scripts\python.exe -m pytest deeptutor/learning/tests tests/capabilities tests/services/session/test_mastery_group_runtime.py tests/api/test_mastery_path_reviews.py tests/api/test_mastery_path_turn_cancellation.py -q
```

前端在 `web/` 运行 `npm run check:fast`。回归用例覆盖大纲编辑和重排、已知题量小计、进度条、题卡以及看板开场文案。事项 4 记录的 Prism 测试失败源于 Windows 换行符，已在测试读取样式表时统一换行格式。

### 3.7 既有档案与偏好出处（2026-12-15 核查）

本节保留原调查的来源，便于核对哪些规则出自学习者的明确要求。运行数据位于 `D:\DeepTutor\data\user\workspace\learning\mastery\mastery.sqlite3` 的 `mastery_paths.state_json`。调查时「机器学习与统计学习基础」的路径 ID 为 `topic_5cd5041cc4104388be4ce1440282bed4`，版本为 1242。

`LearnerProfile` 随路径保存。`prior_knowledge`、`target_level`、`time_budget` 已填写，`preferences` 为空，`teaching_strategy` 为 `probe_first`。`notes` 中要求只采用 `memory/procedure` 并补充奇异值分解。泛函分析、高等概率论、拓扑学和偏微分方程路径也曾提出免复述要求。部分路径要求通过后提供可选反思题，仍作为各自的课程偏好。

- `learning/service.py` 按字段合并入门资料。清空字段需指定 `clear_fields`，附本轮逐字引用 `clear_request` 和当前版本。`capabilities/mastery/tools.py` 的 `_profile_status()` 根据档案是否为空决定是否询问入门需求。
- `learning/teaching.py` 允许每批 1～6 项变更，每条路径最多 6 条明确偏好和 12 条知识点观察。新增偏好要求 `learner_report` 和当前消息原文。`teaching_guidance()` 默认提供当前知识点最近 3 条观察，观察本身不授予掌握分。
- 调查时机器学习路径已有 6 条偏好和 8 条观察。观察绑定本路径的知识点 ID。`direct_answer_no_restating` 在档案中的证据只有「重新写入偏好」，下表保留从对话中找到的原话。`ask_choice_on_new_kp` 最初限定于该路径，本次讨论已将其纳入通用规范。

六条偏好均由学习者提出。以正确反馈为例，12 月 5 日 19:33 的回复仍含思路解释，19:58 收到明确要求，20:47 首次出现「正确。当前进度 0.8/0.9」。下表区分对话提出时间和写入档案的时间。

| 偏好 | 用户原话出处 | 写入时间 |
|---|---|---|
| `correct_answer_reply_format` | 12-05 19:58「硬性要求：每次我回答正确时，将你那些解释思路的文字换成…」 | 12-07 21:48 |
| `no_provenance_meta` | 12-05 19:38「请记住，'以下是我的讲解与推导，幻灯片本身只给公式'这种话今后也不要出现」 | 12-05 19:37 |
| `wrong_answer_flow` | 12-05 19:58「我的回答不正确或不完全正确时，你的用语必须柔和、有耐心，此时你可以根据答案猜测我的思路或错因，但必须询问我你的猜测是否正确，且必须询问我下一步是针对我的错因讲解此题还是继续下一题」 | 12-05 19:37 |
| `direct_answer_no_restating` | 12-09 00:39「给出的回复必须正面且直接地回应问题，禁止通过复述或解释原问题的方式淹没核心判断」 | 12-09 00:42 |
| `ask_choice_on_new_kp` | 12-11 13:49「请在本精通之路的profile中记住：从现在开始，进入新知识点时，先询问我'直接做题'还是'先做讲解'」 | 12-11 13:49 |
| `explanation_quality` | 12-11 13:59「讲解新知识时，将我视为当前知识点的初学者…说明每个符号的含义、公式的设计动机及推导过程，最后通过简单的数值例子展示完整计算」 | 12-11 13:49 |

---

## 事项 4：取消复习到期时打开新会话自动发送复习文案

**需求**：精通之路复习到期时，打开新会话会自动发送一条复习文案消息，取消这个功能。

**链路**（全部在前端，后端不参与发送）

写入点，即把开场文案存进待发送槽位的地方，槽位键为 `mastery_opening:<会话路由>`：

| # | 位置 | 入口 | 模式 | 是否自动发送 |
|---|---|---|---|---|
| 1 | `web/components/learning/LearningDashboard.tsx:88` | 学习看板「该做的事」到期复习卡片（现代布局） | review | 是 |
| 2 | `web/features/ui-layout/classic/ClassicLearningDashboard.tsx:130` | 同上（经典布局） | review | 是 |
| 3 | `web/components/space/learning/TopicAtlas.tsx:90` | 精通之路总览页到期横幅「开始复习：<名称>」 | review | 是 |
| 4 | `web/app/(workspace)/learning/mastery/[pathId]/page.tsx:390` | 复习计划里的「开始复习」（`startReview`） | review | 是 |
| 5 | 同一文件 `:593` | 页面顶部「下一步」，当 `topic.next.action === "review"` | review | 是 |
| 6 | 同一文件 `:640` | 「Design the outline with the tutor」 | outline | 是 |
| 7 | `web/app/(workspace)/learning/mastery/page.tsx:85` | 新建目标后直接进入大纲会话 | outline | 是 |
| 8 | 同一文件 `:382` | 看板上的「辅导我这个知识点」（`startBoardTutoring`） | — | 否，槽位为 `mastery_path`，由 `MasteryStudy.tsx:388-398` 取出后填进输入框 |

`web/components/chat/home/MasteryHandoffCard.tsx:117` 同第 8 行，走 `mastery_path` 槽位，只预填不发送。

文案由 `web/lib/mastery-mode.ts:96-114` 的 `masteryOpeningMessage()` 生成：有点名时为「Let's review what is due today: {{items}}.」，无点名时为「Let's review what I have already learned.」。

消费点：`web/hooks/useMasteryOpening.ts:34-48`。会话就绪、无消息、未在加载时取出槽位内容并直接 `submit()` 发送，成功后用 `openingSentRef` 锁定，避免重复发送。

**关键发现**

`useMasteryOpening.ts:40-42` 的取值是「槽位内容优先，否则回落到 `masteryOpeningMessage(sessionMode, t)`」。因此只要新会话以 review 模式打开，即使没有任何入口写过槽位，也会自动发送那句兜底文案「Let's review what I have already learned.」。取消时必须连这条回落一起处理，只清槽位不够。

同一机制也作用于 outline 模式，打开大纲会话会自动发送「Use the materials I chose and design the outline for this goal with me.」。

主聊天里的精通之路跳转卡片（`web/components/chat/home/MasteryHandoffCard.tsx:117`）走的是另一条路径：它写入 `mastery_path` 槽位，由 `MasteryStudy.tsx:387-398` 取出后填进输入框，不自动发送。后端 `deeptutor/tools/mastery_nav.py` 只提供 `opening_message` 文本，不触发发送。

**入口核对（2026-12-15）**

用户点名的两个入口，核对结果如下。

入口一（用户确认）：学习看板「该做的事」里的到期复习卡片，点击后跳入复习会话并自动发送。位置 `LearningDashboard.tsx:78-99` 与 `ClassicLearningDashboard.tsx:120-141`，两套布局各一处。这是本次要取消的主要目标。

入口二：精通之路详情页「精通会话」面板的「从新视角开启会话」。位置 `web/components/space/learning/SessionCamp.tsx:137-144`，调用 `openStudy()` 跳到 `masterySessionsRoute(pathId)`，不带模式参数，因此 `requestedMode` 归一化为 `study`（`sessions/page.tsx`），新建会话时写入 `masterySessionMode: requestedMode`（`ChatStateAdapter.tsx:773-775`）。study 模式的开场文案为空（`mastery-mode.ts:114`），所以**当前版本这个入口不会自动发送**。

旧版本会。v1.7.4 的待发送槽位是单一全局键 `mastery_opening`（`MASTERY_OPENING_SCOPE`），任何入口写入的复习文案会被随后打开的任意精通会话取走并发送。v1.7.7 的提交 `495d0d2af`（#3229）把槽位改为按路径与模式隔离（`masteryOpeningScope`），串号消失。`SessionCamp.tsx` 自 v1.7.4 起没有改动。

**触发入口最终确认（2026-12-15 16:28）**

用户再次遇到自动发送，并更正了此前的记忆：触发点就是学习看板「该做的事」里的到期复习卡片，不是「从新视角开启会话」。截图显示的是经典布局（通用工作区 + 左侧对话栏），对应 `ClassicLearningDashboard.tsx:130`；现代布局的同一处在 `LearningDashboard.tsx:88`。

旁证：左侧「学习记录」里多条会话标题为「我们来复习今天到期…」与「我们先复习今天到期的这几项：…」，与 `masteryOpeningMessage("review", …)` 的中文文案（`web/locales/zh/app.json:3623`「我们来复习今天到期的这几项：{{items}}。」）一致，说明这些会话都是由到期入口自动发出的。

因此入口二排除，此前记录的「偶发意外发送」假设（`useMasteryStudySession.ts:327-328` 模式残留）作废，不再需要观察。

截图左下角的 `localhost:3782/learning/practice?dt_workspace=` 是鼠标悬停时的链接预览，不是触发点；已核实 `web/app/(workspace)/learning/practice/` 不写任何待发送槽位。

**实施要点**

只删除到期卡片的 `onClick` 写入并不够。卡片仍跳到 review 模式会话，`useMasteryOpening.ts:40-42` 在槽位为空时会回落到 `masteryOpeningMessage(sessionMode, t)`，于是自动发出兜底文案「我们来复习一下我已经学过的内容。」。因此 review 模式的自动开场必须整体关闭：槽位写入与兜底回落要一起处理。

若采用「保留文案、改为填入输入框」，可复用现成的预填通道：`MasteryStudy.tsx:388-398` 已在消费 `mastery_path` 槽位并通过 `prefillInputRef` 填入输入框。用户最终选择的是「完全不产生文案」，此路径不采用，留作备查。

**已确认的决策（2026-12-15 用户确认）**

1. 取消方式：完全不产生文案。点击到期卡片后打开的复习会话是空会话，由用户自行输入。
2. 范围：只取消学习看板「该做的事」的到期复习卡片，两套布局各一处（写入点 1、2）。其余三个 review 写入点（总览页到期横幅、详情页「下一步」、复习计划「开始复习」）保持现状，继续自动发送。
3. outline 模式不动（写入点 6、7 保持现状）。
4. 入口按钮本身的文案与外观不变。

**实施方案（待用户下令后实施）**

难点：只删除卡片的 `onClick` 写入不够。卡片仍跳到 review 模式会话，`useMasteryOpening.ts:40-42` 在槽位为空时会回落到 `masteryOpeningMessage(sessionMode, t)`，自动发出兜底文案「我们来复习一下我已经学过的内容。」。而决策 2 要求其余 review 入口继续自动发送，因此不能整体关闭 review 模式的自动开场，需要一个只对这两张卡片生效的抑制标记。

推荐做法（哨兵槽位）：

1. `web/lib/mastery-mode.ts` 导出一个哨兵常量（例如 `NO_OPENING`），仅作标记用，不是文案。
2. 两处卡片的 `onClick` 不再调用 `masteryOpeningMessage("review", …)`，改为写入哨兵：`setPendingPrompt(NO_OPENING, masteryOpeningScope(topic.path_id, "review", topic.content_workspace_id || ""))`。`href` 保持 review 模式不变，会话行为不受影响。
3. `web/hooks/useMasteryOpening.ts` 取出槽位后，若值等于哨兵，则只锁存 `openingSentRef.current = scope`，不 `submit()`、也不回落到兜底文案，也不需要写回槽位。
4. 测试：`web/tests/mastery-opening.spec.tsx` 增加一条「哨兵槽位 → 会话打开但不发送」；`web/tests/mastery-mode.test.ts` 若断言了卡片文案生成，需同步。

备选做法：整体去掉 review 模式的兜底回落（`useMasteryOpening.ts:40-42`）。改动更小，但会影响任何「以 review 模式打开且没有槽位」的新会话，不完全符合决策 2 的「只取消看板卡片」，因此不采用。

**实施影响**：改动位于 `web/`，需重建前端并重启服务，约 5–10 分钟不可用。

**实施结果（2026-12-15）**

已按哨兵方案实施，改动五个文件，详见 `MODIFICATIONS.md` 第 3 节：

1. `web/lib/mastery-mode.ts`：导出 `NO_OPENING` 哨兵常量。
2. `web/components/learning/LearningDashboard.tsx` 与 `web/features/ui-layout/classic/ClassicLearningDashboard.tsx`：到期复习卡片的 `onClick` 改为写入哨兵，不再生成文案；`href` 与卡片外观不变。
3. `web/hooks/useMasteryOpening.ts`：槽位值为哨兵时只锁存，不提交、不回落。
4. `web/tests/mastery-opening.spec.tsx`：新增「哨兵槽位不发送」用例。

验证：`vitest run tests/mastery-opening.spec.tsx` 15 项通过；`node ./scripts/typecheck.mjs` 通过；改动文件 eslint 通过。`run-node-tests.mjs` 有 1 项既有失败（Prism 主题调色板），在未改动的源码上同样失败，与本次改动无关。

事项 3 的生产构建已包含此改动。Prism 测试的换行兼容问题也已修复。

---

## 事项 5 归档精通之路并暂停复习提醒

考试结束后，学习者可以暂停整门课程，日后再按需恢复。归档由学习者主动操作，任何完成度的课程都可以归档。长期逾期不会触发自动归档。

### 5.1 使用方式

在课程详情页选择「更多操作 → 归档课程」。总览按「学习中」和「已归档」分别统计课程。归档后，学习看板、日历、精通之路总览和导师的课程推荐都会排除这门课。侧栏和近期会话也会收起相关对话。

从「精通之路 → 已归档」打开课程，可以查阅大纲、掌握度、学习资料和会话。打开历史链接不会启动教学或提交答案。课程归档保留原有的会话置顶和单独归档设置，日历上的学习足迹也会保留。

点击详情页的「恢复课程」即可继续学习。复习仍按原日期计算。例如，归档前已经逾期两个月的知识点，恢复后会立即回到待复习列表。归档期间到期的知识点也按此规则处理。

### 5.2 实现与验证

课程沿用已有的 `TopicMetadata.status` 字段。旧课程无需迁移。列表默认只返回学习中的课程，总览用 `status=all` 读取两组数据。详情页通过 `PUT /api/mastery-paths/topics/{path_id}/status` 提交目标状态和页面读取时的课程版本号。

切换状态时只更新课程状态、版本和相关时间记录。掌握度、答题记录、待答题和复习日期保持原值。导师正在回复或页面版本过旧时，操作会提示稍后重试。归档期间，旧页面、导师工具和关联练习都无法改写课程进度。

回归测试使用独立的课程和会话，覆盖日历、导师导航、待答题、旧页面写入和工作区隔离。用 Edge 打开生产构建后，已验证归档一门逾期两个月的测试课程，刷新后能查阅原对话，两套布局的学习看板均无该课程的提醒。恢复后，原到期日和待复习项目均已恢复。实际课程未作改动。

### 5.3 回归时发现的既有问题

同一会话先展示资料，下一轮再针对同一页独立出题时，如果两次操作的时间戳完全相同，原有的 `_apply_source_assistance` 会把前一轮的资料算作本题提示。此情况在 Windows 上可用相同时间戳复现，出题时间晚 1 毫秒时判定正常。相关用例 `test_previous_teaching_does_not_contaminate_new_assessment` 曾偶发失败，最终整组复测通过。本次保留原评分逻辑。

---

## 进度记录

- 2026-12-15：建立本文件。完成事项 1、2、3 的只读调查；未改动任何代码，服务未中断。
- 2026-12-15：事项 1 结案（现有开关满足需求）。事项 2 现象经用户确认，机制已定位到两条路径，修复方向待确认。本文件由 `D:\BaiduSyncdisk\助手\DeepTutor改造事项.md` 迁入仓库根目录。
- 2026-12-15：事项 2 的四项决策已确认（暂不实施、卡片只提示不滚动、离开底部后一直保持直到主动恢复、全部对话界面生效），修复方向 A/B/C 全部采纳。
- 2026-12-15：新增事项 4（取消复习到期时打开新会话自动发送复习文案），完成只读调查并记录链路与待确认问题；未改动代码，服务未中断。
- 2026-12-15：事项 2 结案。核实确认运行构建与源码一致（指纹匹配），共用 hook 自 v1.7.4 未变，变化在 `MasteryStudy.tsx` 的 `onScroll`（v1.7.4 流式期间只武装不释放，当前版本改用共用 handler）。用户对当前行为满意，不再处理。
- 2026-12-15：事项 4 入口核对。「从新视角开启会话」在当前版本不会自动发送（旧版本因全局槽位串号会发送，v1.7.7 的 #3229 已隔离）；精通之路总览页的卡片不发送，会发送的是同页到期横幅按钮与学习看板的到期复习卡片。
- 2026-12-15：事项 4 触发入口最终确认。用户更正记忆，自动发送发生在学习看板「该做的事」的到期复习卡片（经典布局 `ClassicLearningDashboard.tsx:130`），与入口一一致；「从新视角开启会话」排除，偶发发送假设作废。记录了完整的写入点清单与实施要点（review 兜底回落必须一并处理）。
- 2026-12-15：事项 4 决策确认。完全不产生文案；只取消学习看板到期复习卡片（两套布局）；outline 不动；入口外观不变。实施方案定为「哨兵槽位」，避免整体关闭 review 自动开场而影响其余三个入口。暂存，等用户下令。
- 2026-12-15：事项 4 实施完成。哨兵槽位方案落地，五个文件改动，单元测试、类型检查、lint 通过；已提交推送。运行中的前端仍是旧构建，需用户从桌面重启后生效。
- 2026-12-15 事项 3 已核对机器学习路径的六条偏好及对话出处，详见 3.7。答题反馈和学习方式选择统一写入教学规范，路径档案继续保存课程例外。
- 2026-12-15 事项 3 已补齐默认免复述、动态答题容量、自主确认掌握及复习排期的实施与验收方案。仅更新计划，程序、服务和学习数据均未改动。
- 2026-12-15 事项 3 已完成实施、回归测试和生产构建，提交为 `0fc09d1b7`。验证结果见 [改动记录](MODIFICATIONS.md) 第 5 节。
- 2026-12-16 事项 5 已完成课程归档、恢复和复习提醒筛选。服务停止期间完成生产构建并核对启动器的复用标记。测试结果见 [改动记录](MODIFICATIONS.md) 第 6 节。
