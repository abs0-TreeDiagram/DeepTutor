// Optional Windows check. Run node apps/android/tests/reader.browser.cjs with Edge installed.
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const modules = join(__dirname, "../../../web/node_modules");
const { chromium } = require(join(modules, "playwright"));
const app = join(__dirname, "../app");
const assets = join(app, "src/main/assets");
const generated = join(app, "build/generated/mathAssets");
const preview = join(app, "build/reports/previews");
const origin = "https://reader.invalid/";
const staged = existsSync(join(generated, "marked.umd.js"));
const template = readFileSync(join(assets, "reader.html"), "utf8");

const lesson = String.raw`## 为什么两条曲线的法向加速度相同？

在曲面 \(x(u,v)=(u,v,uv)\) 上，两条曲线都经过原点，此时的单位法向量为 \(n=(0,0,1)\)。沿这条法线的加速度，正好等于速度的第三个分量对时间的导数。

### 先看两条路径

1. 取 \((u,v)=(t,t)\)，曲线的高度为 \(z=t^2\)。
2. 取 \((u,v)=(t+t^2,t-t^2)\)，高度为 \(z=t^2-t^4\)。

| 曲线 | 初速度 \(r'(0)\) | 加速度 \(r''(0)\) | 法向分量 \(r''(0)\cdot n\) |
| --- | :---: | :---: | :---: |
| 第一条 | \((1,1,0)\) | \((0,0,2)\) | \(2\) |
| 第二条 | \((1,1,0)\) | \((2,-2,2)\) | \(2\) |

### 为什么这种相等是必然的？

对 \(z=uv\) 连续求两次导数。
\[
z''=u''v+2u'v'+uv''.
\]
在原点 \(u=v=0\)，只剩下中间一项。两条路径都有 \(u'=v'=1\)，所以 \(z''(0)=2\)。

> **几何直觉**　两条曲线的加速度相差 \((2,-2,0)\)，这个向量完全落在切平面内，对法向分量没有贡献。`;

function html(text, theme) {
  const safe = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  return template.replace("@size@", "16.0").replace("@theme@", theme).replace("@source@", () => safe);
}

async function measure(page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() => document.title ===
    "dt-" + Math.ceil(document.querySelector("#doc").getBoundingClientRect().height));
  return page.evaluate(() => {
    const wrap = document.querySelector(".table-scroll");
    return {
      height: Number(document.title.substring(3)),
      excess: document.documentElement.scrollWidth - innerWidth,
      tableOverflow: wrap ? wrap.scrollWidth - wrap.clientWidth : 0,
      tableScroll: wrap ? getComputedStyle(wrap).overflowX : null,
      body: getComputedStyle(document.body).color,
      accent: getComputedStyle(document.querySelector("blockquote")).borderLeftColor,
      heading: parseFloat(getComputedStyle(document.querySelector("h2")).fontSize),
      fonts: [...document.fonts].filter(f => f.status === "loaded").map(f => f.family),
      violations: window.violations
    };
  });
}

async function check() {
  // Playwright creates a disposable profile. Every request is fulfilled locally or rejected.
  const browser = await chromium.launch({
    channel:"msedge", headless:true,
    args:["--disable-background-networking", "--disable-sync", "--host-resolver-rules=MAP * ~NOTFOUND"]
  });
  try {
    const wide = {width:800, height:840};
    const ctx = await browser.newContext({
      viewport:wide, deviceScaleFactor:1.5, locale:"zh-CN", offline:true, serviceWorkers:"block"
    });
    const failures = [];
    let source;
    await ctx.route("**/*", route => {
      const url = route.request().url();
      if (url === origin) return route.fulfill({contentType:"text/html; charset=utf-8", body:source});
      const path = url.startsWith(origin) ? url.slice(origin.length) : "";
      if (path === "render.js") return route.fulfill({path:join(assets, path)});
      if (path === "study-marks.js") return route.fulfill({path:join(__dirname, "../../../web/lib", path)});
      if (/^(?:katex\.min\.(?:js|css)|marked\.umd\.js|fonts\/KaTeX_[\w-]+\.woff2)$/.test(path)) {
        const dir = staged ? generated : join(modules, path === "marked.umd.js" ? "marked/lib" : "katex/dist");
        return route.fulfill({path:join(dir, path)});
      }
      failures.push("Unexpected resource " + url);
      return route.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on("pageerror", e => failures.push(e.message));
    await page.addInitScript(() => {
      window.violations = [];
      document.addEventListener("securitypolicyviolation", e => window.violations.push(e.effectiveDirective));
    });
    for (const theme of ["light", "dark"]) {
      source = html(lesson, theme);
      await page.setViewportSize(wide);
      await page.goto(origin);
      const full = await measure(page);
      assert.deepEqual(full.violations, []);
      assert.ok(full.fonts.includes("KaTeX_Main"));
      assert.equal(full.body, theme === "light" ? "rgb(23, 38, 33)" : "rgb(224, 235, 230)");
      assert.equal(full.accent, theme === "light" ? "rgb(0, 107, 95)" : "rgb(137, 213, 198)");
      assert.ok(full.heading > 16);
      assert.equal(await page.locator("ol > li").count(), 2);
      assert.equal(await page.locator("td .katex").count(), 6);
      assert.equal(await page.locator(".katex-error").count(), 0);
      assert.equal(await page.locator(".katex-display").count(), 1);
      assert.equal(await page.locator("blockquote strong").textContent(), "几何直觉");
      assert.equal(full.excess, 0);
      assert.equal(full.tableOverflow, 0);
      const check = await page.evaluate(() => {
        const root = document.querySelector("#doc");
        const selection = window.getSelection();
        selection.selectAllChildren(root.querySelector("blockquote"));
        const quote = StudyMarks.capture(root);
        selection.removeAllRanges();
        const range = StudyMarks.paint([[root, [{...quote, style:"yellow", id:"1"}]]], "1");
        const filled = CSS.highlights.get("dt-study-yellow").size;
        StudyMarks.paint([]);
        return [quote.markdown, range.getBoundingClientRect().width, filled, CSS.highlights.size];
      });
      assert.match(check[0], /\*\*几何直觉\*\*.*\$\(2,-2,0\)\$/);
      assert.ok(check[1] > 0);
      assert.deepEqual(check.slice(2), [1,0]);
      await page.evaluate(() => {
        window.studySelectionEnabled = true;
        document.getSelection().selectAllChildren(document.querySelector("blockquote strong"));
      });
      await page.waitForFunction(() => document.title.startsWith("dt-selection-"));
      assert.equal(await page.evaluate(() => StudyMarks.capture(document.getElementById("doc")).quote), "几何直觉");
      await page.evaluate(() => {
        window.studySelectionEnabled = false;
        document.getSelection().removeAllRanges();
      });
      await page.setViewportSize({width:320, height:720});
      const narrow = await measure(page);
      assert.ok(narrow.height > full.height);
      assert.equal(narrow.excess, 0);
      assert.ok(narrow.tableOverflow > 0);
      assert.equal(narrow.tableScroll, "auto");
      await page.setViewportSize(wide);
      assert.equal((await measure(page)).height, full.height);
      console.log(theme, "wide", full.height, "narrow", narrow.height, "table overflow", narrow.tableOverflow);
      if (theme === "light") {
        // Match the surrounding tablet gutter only for the standalone screenshot.
        await page.evaluate(() => { document.documentElement.style.padding = "24px"; });
        const framed = await measure(page);
        await page.setViewportSize({...wide, height:framed.height + 48});
        mkdirSync(preview, {recursive:true});
        await page.screenshot({path:join(preview, "markdown.png")});
      }
    }
    // Revisit the middle of a multi-screen answer after a small width change
    // and a split-screen resize. Use the same block syntax as the tablet.
    const block = String.raw`## 约束检查

> 先核对**操作权限**，再检查数据是否满足约束。

$$\text{输入}
\rightarrow \text{校验}
\rightarrow \text{结果}$$

---

### 结果

- 接受
- 拒绝`;
    source = html(Array(12).fill(block).join("\n\n"), "light");
    await page.setViewportSize(wide);
    await page.goto(origin);
    const long = await measure(page);
    assert.ok(long.height > 3 * wide.height);
    await page.evaluate(() => { window.firstHeading = document.querySelector("#doc h2"); });
    for (const width of [799, 800, 420, 800]) {
      await page.setViewportSize({width, height:wide.height});
      await page.evaluate(() => {
        const headings = document.querySelectorAll("#doc h2");
        headings[6].scrollIntoView();
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      });
      const state = await measure(page);
      if (width === wide.width) assert.equal(state.height, long.height);
      assert.equal(await page.evaluate(() => window.firstHeading === document.querySelector("#doc h2")), true);
      assert.equal(await page.locator("h2, h3, strong, .katex-display").count(), 48);
      assert.equal(await page.locator(".katex-error").count(), 0);
      assert.ok(await page.locator("h2").nth(6).isVisible());
    }
    console.log("Long reply retained headings, emphasis and formulas after scrolling and resizing");
    source = html('</div><img src="https://blocked.invalid/a"><script>window.injected=true</script>\n' +
      '[链接](https://blocked.invalid/) ![插图](https://blocked.invalid/b)', "light");
    await page.goto(origin);
    assert.equal(await page.locator("a,img,iframe,#doc script").count(), 0);
    assert.ok((await page.locator("#doc").textContent()).includes("<img"));
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    // Exercise CSP separately from the Markdown parser, with offline mode still enforced.
    await page.evaluate(() => {
      const script = document.createElement("script");
      script.textContent = "window.injected=true";
      document.head.append(script);
      new Image().src = "https://blocked.invalid/c";
    });
    await page.waitForFunction(() => window.violations.some(x => x.startsWith("script-src")) &&
      window.violations.includes("img-src"));
    assert.equal(await page.evaluate(() => window.injected), undefined);
    assert.deepEqual(failures, []);
    console.log("PASS", browser.version(), staged ? "staged assets" : "web dependencies");
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
