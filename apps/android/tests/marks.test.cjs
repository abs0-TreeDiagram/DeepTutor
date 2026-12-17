const { join } = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const web = join(__dirname, "../../../web");
const { JSDOM } = require(join(web, "node_modules/jsdom"));
const katex = require(join(web, "node_modules/katex"));
const { projection, capture, locate, paint } = require(join(web, "lib/study-marks.js"));

function page(html) {
  return new JSDOM("<main>" + html + "</main>").window.document.querySelector("main");
}
function selection(a, b = a, start = 0, end = b.length) {
  const range = a.ownerDocument.createRange();
  range.setStart(a, start);
  range.setEnd(b, end);
  return { rangeCount: 1, isCollapsed: range.collapsed, getRangeAt: () => range };
}

test("repeat occurrences survive Markdown rerenders, including astral characters", () => {
  const root = page("<p>🌊相等</p><p>第二处也<strong>相等</strong></p>");
  const node = root.querySelector("strong").firstChild;
  const mark = capture(root, selection(node));
  assert.equal(mark.markdown, "**相等**");
  assert.equal(mark.start, "🌊相等\n第二处也".length);
  root.innerHTML = "<p>新增内容</p><p>🌊相等</p><p>第二处也<em>相等</em></p>";
  const here = locate(projection(root), mark);
  assert.equal(here.startContainer, root.querySelector("em").firstChild);
  assert.equal(locate(projection(page("<p>相等</p><p>相等</p>")), mark), null);
  assert.equal(locate(projection(page("没有这一句")), mark), null);
  assert.equal(locate(projection(page("别处相等")), mark).toString(), "相等");
});

test("a partial formula selection stores a single complete TeX expression", () => {
  const root = page("<p>向量 <strong>长度</strong>" + katex.renderToString("x^2") + " 不变</p>");
  const math = root.querySelector(".katex-html .mathnormal").firstChild;
  const mark = capture(root, selection(math));
  assert.equal(mark.quote, "$x^2$");
  assert.equal(mark.markdown, mark.quote);
  const all = capture(root, selection(root.querySelector("strong").firstChild, root.querySelector("p").lastChild));
  assert.equal(all.markdown, "**长度**$x^2$ 不变");
  const original = root.innerHTML;
  const focused = paint([[root, [{...mark, style:"plain", id:"n"}]]], "n");
  assert.equal(focused.cloneContents().querySelectorAll(".katex").length, 1);
  assert.equal(root.innerHTML, original);
});

test("only tutor bodies are indexed, selection must stay inside one message", () => {
  const root = page('<aside>工具</aside><div class="dt-markable-reply"><p>已知<button>朗读</button></p></div><div class="dt-markable-reply">推论</div>');
  assert.equal(projection(root).text.trim(), "已知\n推论");
  const start = root.querySelector("p").firstChild;
  const end = root.lastChild.firstChild;
  assert.equal(capture(root, selection(start,end)).quote, "已知\n推论");
  assert.equal(capture(root.querySelector("p"),selection(start,end)), null);
  assert.equal(capture(root,selection(start,start,0,0)), null);
});
