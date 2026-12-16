// Run with node --test apps/android/tests/render.test.cjs after installing web dependencies.
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const modules = join(__dirname, "../../../web/node_modules");
const {JSDOM} = require(join(modules, "jsdom"));
function render(text) {
  const window = new JSDOM('<!doctype html><html><body><div id="doc"></div></body></html>', {runScripts:"outside-only"}).window;
  window.document.fonts = { ready:Promise.resolve() };
  window.ResizeObserver = class { observe() {} };
  const doc = window.document.getElementById("doc");
  doc.textContent = text;
  for (const file of ["katex.min.js","contrib/auto-render.min.js"]) {
    window.eval(readFileSync(join(modules, "katex/dist",file),"utf8"));
  }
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
