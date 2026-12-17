// Select desktop teaching rules at build time. Tool calls and persistence are owned by the app.
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname } = require("node:path");
const yaml = require("../../../web/node_modules/js-yaml");

// Select by heading or opening words, never by line number. Fail visibly when an
// upstream edit invalidates a selection instead of silently omitting a policy.
function rule(section, prefix) {
  const matches = section.split(/\r?\n/).map(s => s.trim().replace(/^- /, ""))
    .filter(s => s.startsWith(prefix));
  if (matches.length !== 1) throw new Error("请核对电脑版精通之路规则「" + prefix + "」。");
  return matches[0];
}

function excerpt(line, start, end) {
  const from = start ? line.indexOf(start) : 0;
  const to = end ? line.indexOf(end, from) : line.length;
  if (from < 0 || to <= from) throw new Error("请核对电脑版提示词中的段落「" + line.slice(0, 24) + "」。");
  return line.slice(from, to).trim();
}

function assemble(...rules) {
  const text = rules.flat().join("\n") + "\n";
  const unsupported = text.match(/mastery_\w+|ask_user|read_source|allow_free_text|<think>|\{\{shared:[^}]*\}\}/);
  if (unsupported) throw new Error("平板提示词含有未适配的指令 " + unsupported[0]);
  return text;
}

function selectPrompts(pack, fragments) {
  const runtime = prefix => rule(pack.runtime_policy, prefix);
  const style = prefix => rule(pack.learner_style, prefix);
  const outline = prefix => rule(pack.session.outline, prefix);
  const play = prefix => rule(pack.playbook, prefix);
  const math = fragments.math_latex;
  if (!math?.trim()) throw new Error("缺少共享数学排版规则。");
  const format = runtime("用简洁 Markdown").replace("{{shared:math_latex}}", () => math);
  if (!format.includes(math)) throw new Error("请核对共享数学排版规则的引用。");

  const common = [
    rule(pack.general, "你是学习者"),
    rule(pack.general, "除非学习者明确询问"),
    runtime("不要把内部推演"),
    runtime("学习者的话"),
    format,
    runtime("态度温暖"),
    style("教学方式依次"),
    excerpt(play("**`learner_profile`"), "从他已有的基础开始"),
    style("有可核实的出处"),
  ];
  const plan = assemble(
    common,
    outline("**这个模式"),
    excerpt(outline("这个模式只有"), null, "——") + "。",
    outline("学习者已选好资料"),
    outline("**大纲是围绕"),
    excerpt(outline("向学习者说明"), null, "学习者认可后"),
    excerpt(outline("**模块顺序"), "重排保留", "根据提交回执"),
    excerpt(play("**建课时的需求确认"), "先读资料", "用 `mastery_profile`")
      .replace("用 `ask_user` ", "") + excerpt(play("**建课时的需求确认"), "接受部分回答"),
    excerpt(play("**还没有任何知识点"), "清单里", "他认可了"),
    play("**大纲与题量").replace("`assessment_capacity`", "`capacity`"),
    excerpt(play("**展示与调整题量"), null, "仅在学习者要求时") +
      excerpt(play("**展示与调整题量"), "不要为改题量"),
  );

  const types = play("**按每个小问");
  const explanation = play("**计算和说理分开考");
  const feedback = play("**持久教学反馈");
  const evidence = play("如实说明可见答案线索");
  const pending = play("**有题开着");
  const teaching = [
    rule(pack.general, "沿着大纲教学"),
    runtime("学习者对题目"),
    excerpt(runtime("回顾历史作答"), "引用学生答案", "继续分页"),
    style("选择学习方式").replace(/单独调用.+?或在正文中/, "在正文中").replace("调用 `mastery_prepare_lesson`、", ""),
    style("批改后先看"),
    style("答对时"),
    style("答错或部分正确时"),
    style("学习者提问或质疑"),
    style("系统讲授新知识"),
    excerpt(feedback, "当前明确请求", "用 `mastery_profile.") + excerpt(feedback, "讲过、", "无需每条消息"),
    play("**讲解深度"),
    excerpt(pending, null, "；") + "。",
    excerpt(play("**自主确认"), "仅说「以前学过」", "，以工具回执") + "。",
    types,
    explanation.replace("`expected_answer`", "`key`"),
    play("**出题必须有区分度"),
    play("**一道题只设计一次"),
    excerpt(evidence, "未知表述"),
    excerpt(play("**PDF 证据"), "即使另一个细节", "讲解或练习的任务"),
    play("**语言课程").replace("`path_name` 或 `goal` ", "课程名称或学习目标"),
    play("每一轮聚焦"),
  ];
  const study = assemble(
    common,
    rule(pack.session.study, "**这个模式").replace("`learner_style`", "下列规则"),
    style("仅在 `study`").replace("`learning_stages`", "学习记录"),
    teaching,
  );
  const review = assemble(
    common,
    rule(pack.session.review, "**这个模式"),
    excerpt(rule(pack.session.review, "复习只考"), null, "：那是")
      .replace("到期项由 `mastery_status` 给出，优先做它们", "优先做已到期的复习项") + "。",
    teaching,
  );
  const grade = assemble(
    runtime("学习者的话"),
    excerpt(types, "简答只收"),
    excerpt(explanation, "题干、", "简答的"),
    excerpt(evidence, "未知表述", "；") + "。",
    excerpt(play("学习者可以申诉"), "来源变化或缺失", "每次追问"),
  );
  return { outline: plan, study, review, grade };
}

// Kotlin's ordinary string syntax also treats $ as special. Escape in one pass
// to keep literal LaTeX backslashes, dollar pairs and embedded quotes intact.
function kotlinString(value) {
  const escapes = { '"': '\\"', "\\": "\\\\", "$": "\\$", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  return '"' + value.replace(/["\\$\u0000-\u001f\u2028\u2029]/gu,
    c => escapes[c] ?? "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
}

function generate(desktop, fragments, output) {
  const load = file => yaml.load(readFileSync(file, "utf8"), { schema: yaml.FAILSAFE_SCHEMA });
  const prompts = selectPrompts(load(desktop), load(fragments));
  const lines = [
    "// Generated by mastery-prompts.cjs from the desktop Chinese prompt pack.",
    "package org.deeptutor.lite", "",
    "internal object DesktopMastery {",
    ...Object.entries(prompts).map(([key, value]) => "    val " + key + ": String = " + kotlinString(value)),
    "}", "",
  ];
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, lines.join("\n"), "utf8");
}

if (require.main === module) generate(...process.argv.slice(2));
module.exports = { generate, selectPrompts, kotlinString };
