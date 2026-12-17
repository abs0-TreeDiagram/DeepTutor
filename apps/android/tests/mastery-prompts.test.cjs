// Run from the repository root with node --test apps/android/tests/mastery-prompts.test.cjs.
const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const yaml = require("../../../web/node_modules/js-yaml");
const { generate, selectPrompts, kotlinString } = require("../app/mastery-prompts.cjs");

const root = join(__dirname, "../../../deeptutor");
const desktop = join(root, "capabilities/mastery/prompts/zh/mastery_loop.yaml");
const fragments = join(root, "services/prompt/fragments/zh.yaml");
const read = path => readFileSync(path, "utf8");
const pack = yaml.load(read(desktop));
const shared = yaml.load(read(fragments));
const prompts = selectPrompts(pack, shared);

test("planning asks for missing information, respects skipped answers and keeps teaching separate", () => {
  const text = prompts.outline;
  for (const rule of [
    "只补问会改变大纲的缺失信息", "不要征询教学方式或讲练顺序", "接受部分回答或跳过",
    "说明各模块的目标和顺序", "改到他认可为止", "每一份可用材料", "不要为改题量而重写知识点",
    "`memory`", "`procedure`", "`capacity`", "1～5", "这门目标语言",
  ]) assert.ok(text.includes(rule), rule);
  assert.doesNotMatch(text, /直接做题|先做讲解|assessment_capacity|考查原因，另设/);
});

test("study and review share desktop teaching, feedback and question policies", () => {
  assert.match(prompts.study, /沿着定好的大纲逐点学习/);
  assert.match(prompts.review, /复习只考.*他已经掌握过/);
  assert.doesNotMatch(prompts.review, /沿着定好的大纲逐点学习/);
  for (const text of [prompts.study, prompts.review]) {
    for (const rule of [
      "先讲背景和核心直觉", "标明教材名、页码或式号", "无需声明资料未提及",
      "反复困惑或解释未奏效时", "保留待答题", "等对方选择后再点评", "不要要求先复述",
      "单选题（`choice`）", "简答只收可核验的计算结果", "每个干扰项", "题卡解析 `explanation`",
      "在学习者作答前避免直接给出译文", "当前明确请求优先于旧的风格偏好",
    ]) assert.ok(text.includes(rule), rule);
    assert.doesNotMatch(text, /征求意见并按需修改|`expected_answer`/);
  }
});

test("grading only receives evaluation rules and no desktop tool names reach the model", () => {
  assert.match(prompts.grade, /接受数学上等价的写法/);
  assert.match(prompts.grade, /答案键不确定都不能形成负面证据/);
  assert.doesNotMatch(prompts.grade, /讲解此题|继续下一题|大纲|学习方式|排版|LaTeX/);
  for (const [mode, text] of Object.entries(prompts)) {
    if (mode !== "grade") assert.ok(text.includes(shared.math_latex));
    assert.doesNotMatch(text, /mastery_\w+|ask_user|read_source|\{\{shared:|<think>|allow_free_text/);
  }
});

test("desktop edits are reflected in all applicable modes and broken sections stop generation", () => {
  const modified = {
    ...pack,
    learner_style: pack.learner_style.replace("再说明必要依据", "给出一个反例"),
    playbook: pack.playbook.replace("接受数学上等价的写法", "接受等价的分式"),
  };
  const next = selectPrompts(modified, shared);
  assert.equal(next.outline, prompts.outline);
  for (const mode of ["study", "review"]) assert.match(next[mode], /给出一个反例/);
  for (const mode of ["study", "review", "grade"]) assert.match(next[mode], /接受等价的分式/);
  assert.throws(() => selectPrompts({ ...pack, learner_style: "" }, shared), /请核对/);
  assert.throws(() => selectPrompts(pack, {}), /数学排版/);
  assert.throws(() => selectPrompts(pack, { math_latex: "use mastery_quiz" }), /未适配/);
});

test("Windows paths, CRLF, backslashes, doubled dollars and Kotlin interpolation survive generation", t => {
  const dir = mkdtempSync(join(tmpdir(), "精通之路 prompts "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, "大纲.yaml");
  const math = join(dir, "公式.yaml");
  const output = join(dir, "generated", "DesktopMastery.kt");
  writeFileSync(input, read(desktop).replace(/\r?\n/g, "\r\n"));
  const sample = '"$x$" $$\\frac{1}{2}$$ $' + '{ignored} \\\\';
  writeFileSync(math, yaml.dump({ math_latex: sample }));
  generate(input, math, output);
  const source = read(output);
  assert.match(source, /^package org\.deeptutor\.lite$/m);
  assert.match(source, /^internal object DesktopMastery \{/m);
  const rows = [...source.matchAll(/^    val (\w+): String = (".*")$/gm)];
  assert.deepEqual(rows.map(row => row[1]), ["outline", "study", "review", "grade"]);
  const expected = selectPrompts(pack, { math_latex: sample });
  for (const [, name, literal] of rows) {
    assert.doesNotMatch(literal, /(?<!\\)\$/);
    assert.equal(JSON.parse(literal.replaceAll("\\$", "$")), expected[name]);
  }
  assert.equal(kotlinString("$x"), '"\\$x"');
  assert.equal(kotlinString("\\frac"), '"\\\\frac"');
  assert.equal(kotlinString("\n\r\t"), '"\\n\\r\\t"');
});
