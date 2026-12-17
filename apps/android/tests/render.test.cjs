// Run with node --test apps/android/tests/render.test.cjs after installing web dependencies.
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const modules = join(__dirname, "../../../web/node_modules");
const {JSDOM} = require(join(modules, "jsdom"));
function render(text, {markdown = true} = {}) {
  const window = new JSDOM('<!doctype html><html><body><div id="doc"></div></body></html>', {runScripts:"outside-only"}).window;
  window.document.fonts = { ready:Promise.resolve() };
  window.ResizeObserver = class { observe() {} };
  const doc = window.document.getElementById("doc");
  doc.textContent = text;
  window.eval(readFileSync(join(modules, "katex/dist/katex.min.js"),"utf8"));
  if (markdown) window.eval(readFileSync(join(modules, "marked/lib/marked.umd.js"), "utf8"));
  window.eval(readFileSync(join(__dirname,"../app/src/main/assets/render.js"),"utf8"));
  return doc;
}
test("the math renderer supports Chinese text and common delimiters", () => {
  const doc = render("## 例题\n**切向量** \\(r'(0)\\) 和 $v$\n\\[a^2+b^2=c^2\\]\n$$\\frac{1}{2}$$");
  assert.equal(doc.querySelector("h2").textContent,"例题");
  assert.equal(doc.querySelector("strong").textContent,"切向量");
  assert.equal(doc.querySelectorAll(".katex").length,4);
  assert.equal(doc.querySelectorAll(".katex-display").length,2);
});
test("source and model text cannot turn into executable markup", () => {
  const doc = render('</div><img src="https://example.org" onerror="alert(1)"><script>1</script>\n' +
    '$\\href{javascript:alert(1)}{bad}$\n\x60$z$\x60');
  assert.equal(doc.querySelectorAll("script,img,iframe,a").length,0);
  assert.equal(doc.querySelector("code").textContent,"$z$");
  assert.ok(doc.textContent.includes("<img"));
});
test("nested lists, Chinese emphasis, quotes and headings retain their structure", () => {
  const doc = render("# 方向导数\n这是**结论：**方向固定后，*长度*会影响结果。\n\n" +
    "> **（提醒）**先看单位向量。\n\n3. 第一步\n   - 取向量\n   - 求长度\n4. 第二步\n\n---\n\n" +
    "### 验算\n~~旧结果~~\n新结果");
  assert.equal(doc.querySelector("h1").textContent, "方向导数");
  assert.equal(doc.querySelector("p strong").textContent, "结论：");
  assert.equal(doc.querySelector("em").textContent, "长度");
  assert.equal(doc.querySelector("blockquote strong").textContent, "（提醒）");
  assert.equal(doc.querySelector("ol").start, 3);
  assert.equal(doc.querySelectorAll("ol > li > ul > li").length, 2);
  assert.equal(doc.querySelector("hr + h3").textContent, "验算");
  assert.equal(doc.querySelector("del").textContent, "旧结果");
  assert.equal(doc.querySelectorAll("del + br").length, 1);
});
test("GFM tables and emphasis preserve TeX punctuation before Markdown parsing", () => {
  const doc = render("| 目标 | 表达式 |\n| :--- | ---: |\n" +
    "| **长度** | $|x_1|+|x_2|$ |\n| 导数 | \\(v_i^*\\) |\n\n" +
    "**推导 $x_1*x_2$**\n\\[\n\\begin{aligned} a_1 &= b_1 \\\\ a_2 &= b_2 \\end{aligned}\n\\]");
  assert.equal(doc.querySelectorAll(".table-scroll table tbody tr").length, 2);
  assert.equal(doc.querySelectorAll("td").length, 4);
  assert.equal(doc.querySelector("td strong").textContent, "长度");
  assert.equal(doc.querySelector("td:last-child").style.textAlign, "right");
  assert.equal(doc.querySelectorAll("td .katex").length, 2);
  assert.equal(doc.querySelector("td annotation").textContent, "|x_1|+|x_2|");
  assert.equal(doc.querySelector("strong annotation").textContent, "x_1*x_2");
  assert.equal(doc.querySelectorAll(".katex-display .katex").length, 1);
  assert.equal(doc.querySelectorAll(".katex-error").length, 0);
});
test("literal code, escaped dollars and backslashes never trigger formatting", () => {
  const doc = render("运行 \x60echo $name\x60 后，看 $x$。\\$5 和 \\$10。\\*原样\\*\n\n" +
    "\x60\x60\x60python\nprint('**粗体** $y$')\n\x60\x60\x60\n\n" +
    "~~~\n\\[z\\]\n~~~\n\n下一句是 \\(x^2\\)。");
  assert.equal(doc.querySelectorAll(".katex").length, 2);
  assert.equal(doc.querySelectorAll("code .katex,code strong,em").length, 0);
  assert.equal(doc.querySelector("code").textContent, "echo $name");
  assert.ok(doc.textContent.includes("$5 和 $10。*原样*"));
  assert.equal(doc.querySelector("pre code").textContent, "print('**粗体** $y$')");
  assert.equal(doc.querySelectorAll("pre code")[1].textContent, "\\[z\\]");
});
test("multiline TeX inside a quote excludes Markdown prefixes but keeps inequalities", () => {
  const doc = render("\x60\x60\x60$code$\x60\x60\x60 是行内代码。\n\n> 注意\n> $$\n> x > y\n> $$");
  assert.equal(doc.querySelector("code").textContent, "$code$");
  assert.equal(doc.querySelector("blockquote .katex-display annotation").textContent.trim(), "x > y");
});
test("links and images leave readable labels without any address or external resource", () => {
  const doc = render("[**参考**](javascript:alert(1)) ![图示](https://example.org/x.png)\n" +
    "<iframe src='file:///sdcard/example'></iframe>\n<style>@import 'file:///x';</style>\n" +
    "$\\includegraphics{https://example.org/x.png}$");
  assert.equal(doc.querySelector("strong").textContent, "参考");
  assert.ok(doc.textContent.includes("图示"));
  assert.equal(doc.querySelectorAll("a,img,iframe,script,style,[href],[src],[onerror]").length, 0);
});
test("the raw message remains readable if loading the Markdown library fails", () => {
  const input = "# 例题\n\n> 先算 $x$。";
  const doc = render(input, {markdown:false});
  assert.equal(doc.textContent, input);
  assert.match(doc.ownerDocument.title, /^dt-\d+$/);
});
