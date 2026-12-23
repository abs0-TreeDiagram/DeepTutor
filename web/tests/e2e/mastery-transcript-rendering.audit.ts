import { expect, test, type Page } from "@playwright/test";
import { emptyLearningIndex } from "./fixtures/learning-index";
import { sourceModuleInventory } from "./fixtures/modules";

test.use({
  viewport: { width: 1707, height: 1067 },
  contextOptions: { reducedMotion: "reduce" },
});

const pathId = "render-topic";
const sessionId = "render-session";
const messages = Array.from({ length: 52 }, (_, index) => {
  const user = index % 2 === 0;
  const derivation = Array.from({ length: 40 }, (_, term) =>
    `Term $\\frac{x_${term}^2+1}{n+1}$.`,
  ).join(" ");
  const displayEquation = index === 1
    ? `$$\n${Array.from({ length: 24 }, (_, term) => `x_{${term}}`).join(" + ")} = \\text{FormulaEnd}\n$$\n\n`
    : "";
  return {
    id: index + 1,
    session_id: sessionId,
    parent_message_id: index || null,
    role: user ? "user" : "assistant",
    capability: "mastery_path",
    content: user ? `Question ${index / 2 + 1}` : `Derivation ${(index + 1) / 2}\n\n${displayEquation}${derivation}`,
    events: [],
    attachments: [],
    created_at: 1,
  };
});

async function openSession(page: Page, sessionMessages = messages) {
  const readingMarks: Record<string, { quote: string; state: string }[]> = {};
  await page.routeWebSocket("**/ws/**", () => {});
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const save = pathname.match(/^\/api\/sessions\/render-session\/messages\/(\d+)\/read-ranges$/);
    if (save && route.request().method() === "PUT") {
      const { ranges } = route.request().postDataJSON();
      readingMarks[save[1]] = ranges;
      return route.fulfill({ json: { ranges } });
    }
    const fixtures: Record<string, unknown> = {
      "/api/task-board": { cards: [], columns: [] },
      [`/api/sessions/${sessionId}/threads`]: {
        threads: [{
          id: "side", session_id: "side", title: "Test transcript", created_at: 10,
          updated_at: 100, message_count: sessionMessages.length, last_message: "",
          preferences: {
            parent_session_id: sessionId, session_kind: "selection_tutor", answer_by: "dito",
          },
        }],
      },
      "/api/sessions/side": { session_id: "side", messages: sessionMessages },
      "/api/mastery-paths/notes": { entries: [], catalog: [] },
      [`/api/sessions/${sessionId}/read-ranges`]: { messages: readingMarks },
      "/api/auth/status": { enabled: false, authenticated: true, role: "admin", is_admin: true },
      "/api/modules": sourceModuleInventory,
      "/api/settings/ui": { language: "en" },
      "/api/settings": {
        ui: { theme: "light", language: "en", response_language: "en" },
        catalog: {
          version: 1,
          connections: [],
          services: {
            llm: { active_profile_id: null, active_model_id: null, profiles: [] },
          },
        },
      },
      "/api/dashboard/learning-index": emptyLearningIndex,
      "/api/partners": [],
      "/api/partner-groups": [],
      [`/api/mastery-paths/topics/${pathId}`]: {
        path_id: pathId,
        name: "Calculus",
        metadata: {},
        sources: [],
        next: {},
        map: { modules: [], counts: { mastered: 0, total: 1 } },
        reviews: [],
      },
      [`/api/mastery-paths/topics/${pathId}/sessions`]: { sessions: [{ session_id: sessionId }] },
      [`/api/sessions/${sessionId}`]: {
        session_id: sessionId,
        preferences: {
          capability: "mastery_path",
          workspace_mode: "mastery_path",
          mastery_path_id: pathId,
          mastery_session_mode: "study",
        },
        messages: sessionMessages,
      },
    };
    await route.fulfill({ json: fixtures[pathname] ?? {} });
  });

  await page.goto(`/learning/mastery/${pathId}/sessions/${sessionId}`);
  return readingMarks;
}

test("the reading cursor follows the marked prose through resizing, reload and removal", async ({ page }) => {
  const text = ["First $x^2$.", "Second line.", "Skipped.", "Fourth.", "Fifth."].join("\n\n");
  const reading = await openSession(page, messages.slice(0, 4).map(m =>
    m.id === 2 ? { ...m, content: text } : { ...m, content: "More." },
  ));
  const reply = page.locator('[data-chat-message-id="2"]');
  const track = reply.locator('[data-read-track="understood"]');
  const marks = reply.locator("[data-read-mark]");
  const quotes = () => (reading["2"] ?? []).map(r => r.quote.replace(/\s+/g, " "));
  await expect(reply.locator(".katex-mathml")).toHaveCount(1);
  await expect(track).toBeVisible();
  const center = async (line: number) => {
    const box = (await track.boundingBox())!;
    const paragraph = (await reply.locator(".dt-markable-reply p").nth(line).boundingBox())!;
    return { x: box.x + box.width / 2, y: paragraph.y + paragraph.height / 2 };
  };
  const down = await center(1);
  await page.mouse.click(down.x, down.y);
  await expect.poll(quotes).toEqual(["First $x^2$. Second line."]);
  const fourth = await center(3);
  const fifth = await center(4);
  await page.mouse.move(fifth.x, fifth.y);
  await page.mouse.down();
  await page.mouse.move(fourth.x, fourth.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(quotes).toEqual(["First $x^2$. Second line.", "Fourth. Fifth."]);
  await page.reload();
  await expect(marks).toHaveCount(2);
  await page.setViewportSize({ width: 860, height: 880 });
  const first = await center(0);
  await page.mouse.move(first.x, first.y);
  const end = marks.first().locator('[data-read-edge="end"]');
  await end.hover();
  await page.mouse.down();
  await page.mouse.move(first.x, first.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(quotes).toEqual(["First $x^2$.", "Fourth. Fifth."]);
  await marks.last().locator("[data-read-remove]").click();
  await expect.poll(quotes).toEqual(["First $x^2$."]);
  await marks.first().locator("[data-read-remove]").click();
  await expect.poll(quotes).toEqual([]);
  await expect(marks).toHaveCount(0);
});

test("the two tracks share a reply and preserve questions until explicitly overwritten", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const text = ["First.", "Second $x^2$.", "Third.", "Fourth."].join("\n\n");
  const reading = await openSession(page, messages.slice(0, 4).map(m =>
    m.id === 2 ? { ...m, content: text } : { ...m, content: "More." },
  ));
  const reply = page.locator('[data-chat-message-id="2"]');
  const track = (state: string) => reply.locator('[data-read-track="' + state + '"]');
  await expect(reply.locator(".katex-mathml")).toHaveCount(1);
  const point = async (state: string, line: number) => {
    const box = (await track(state).boundingBox())!;
    const row = (await reply.locator(".dt-markable-reply p").nth(line).boundingBox())!;
    return { x: box.x + box.width / 2, y: row.y + row.height / 2 };
  };
  const marks = () => reading["2"]?.map(({ state, quote }) => [state, quote.replace(/\s+/g, " ")]);
  const confusion = await point("confused", 1);
  await page.mouse.click(confusion.x, confusion.y);
  await expect.poll(marks).toEqual([["confused", "Second $x^2$."]]);
  const end = await point("understood", 3);
  expect(end.x).toBeGreaterThan(0);
  expect(confusion.x - end.x).toBeGreaterThan(14);
  await page.mouse.click(end.x, end.y);
  await expect.poll(marks).toEqual([
    ["understood", "First."],
    ["confused", "Second $x^2$."],
    ["understood", "Third. Fourth."],
  ]);
  await page.reload();
  await expect(reply.locator('[data-read-mark="confused"]')).toHaveCount(1);
  await expect(reply.locator('[data-read-mark="understood"]')).toHaveCount(2);
  const resolve = await point("understood", 1);
  await page.mouse.move(resolve.x, resolve.y - 4);
  await page.mouse.down();
  await page.mouse.move(resolve.x, resolve.y + 4, { steps: 4 });
  await page.mouse.up();
  await expect.poll(marks).toEqual([["understood", "First. Second $x^2$. Third. Fourth."]]);
});

test("closing the viewer frees equations and preserves the draft and reading position", async ({ page }) => {
  test.setTimeout(90_000);
  await openSession(page, messages.slice(0, 24));
  await expect(page.locator(".katex")).toHaveCount(481, { timeout: 15000 });
  const activity = page.locator('button[aria-label="Activity"][aria-pressed]');
  await activity.click();
  await page.locator('button[aria-label="New tab"]').click();
  await page.getByText("Test transcript", { exact: true }).first().click();
  const panel = page.locator(".dt-viewer-panel");
  const formulas = panel.locator(".katex");
  await expect(formulas).toHaveCount(481, { timeout: 15000 });
  const input = panel.locator("textarea:visible").first();
  await input.fill("Keep this draft");
  const scroll = panel.locator("[data-chat-scroll-root]");
  await scroll.evaluate(el => { el.scrollTop = 2500; });
  const position = () => scroll.evaluate(el => el.scrollTop);
  await expect.poll(position).toBe(2500);
  await panel.locator('button[aria-label="Close viewer"]').click();
  await expect(formulas).toHaveCount(0);
  await expect(page.locator(".katex")).toHaveCount(481);
  await activity.click();
  await expect(formulas).toHaveCount(481, { timeout: 15000 });
  await expect(input).toHaveValue("Keep this draft");
  await expect.poll(position).toBe(2500);
  await scroll.evaluate(el => { el.scrollTop = 1400; });
  await expect.poll(position).toBe(1400);
});

test("a long learning transcript defers offscreen formulas without losing history or draft text", async ({ page }) => {
  await openSession(page);
  const transcript = page.locator("[data-chat-scroll-root]");
  const firstReply = transcript.locator('[data-chat-message-id="2"]');
  const lastReply = transcript.locator('[data-chat-message-id="52"]');
  const firstFormula = firstReply.locator(".katex-mathml").first();
  const lastFormula = lastReply.locator(".katex-mathml").first();

  await expect(transcript.locator("[data-chat-message-id]")).toHaveCount(52);
  await expect(firstReply.locator(".katex-mathml")).toHaveCount(41, { timeout: 15_000 });
  await expect(firstReply.getByRole("article")).toBeAttached();
  await expect(lastFormula).toBeAttached();
  await expect(lastReply).toHaveCSS("content-visibility", "visible");
  const isRendered = (locator: typeof firstFormula) =>
    locator.evaluate((element) => element.checkVisibility({ contentVisibilityAuto: true }));
  await expect.poll(() => isRendered(firstFormula)).toBe(false);
  await expect.poll(() => isRendered(lastFormula)).toBe(true);

  const composer = page.locator("textarea:visible");
  await composer.pressSequentially("Could you expand this?");
  await expect(composer).toHaveValue("Could you expand this?");

  await page.getByRole("button", { name: "1. Question 1", exact: true }).press("Enter");
  await expect(transcript.locator('[data-turn-key="m1"]')).toBeInViewport();
  await expect.poll(() => isRendered(firstFormula)).toBe(true);
  await expect(firstReply.getByRole("article")).toBeInViewport();
  await expect(firstFormula.locator("math")).toBeAttached();
  await expect(composer).toHaveValue("Could you expand this?");
});

test("typing and composing in a long lesson resize the draft without rewriting textarea children", async ({ page, browserName }) => {
  await openSession(page, messages.slice(0, 24));
  await expect(page.locator(".katex")).toHaveCount(481, { timeout: 15_000 });
  const composer = page.locator("textarea:visible");
  await expect(composer).toBeEditable();
  await composer.focus();

  // Mirroring each keystroke into defaultValue rewrites the textarea's text
  // node, which can trigger style recalculation throughout a long transcript.
  const inspect = await composer.evaluateHandle((element) => {
    const input = element as HTMLTextAreaElement;
    const initial = input.defaultValue;
    let mutations = 0;
    const observer = new MutationObserver(records => { mutations += records.length; });
    observer.observe(input, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      return { connected: input.isConnected, unchanged: input.defaultValue === initial, mutations };
    };
  });

  const prefix = "Please check this: ";
  await composer.pressSequentially(prefix);
  await expect(composer).toHaveValue(prefix);
  if (await page.evaluate(() => CSS.supports("field-sizing", "content"))) {
    await expect(composer).toHaveCSS("field-sizing", "content");
  }
  const height = () => composer.evaluate(element => element.clientHeight);
  const singleLine = await height();
  const phrase = "我想确认这个结论是否总是成立。";
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    try {
      const pinyin = "woxiangquerenzhegejielunshifouzongshichengli";
      for (let i = 1; i <= pinyin.length; i++) {
        await cdp.send("Input.imeSetComposition", {
          text: pinyin.slice(0, i), selectionStart: i, selectionEnd: i,
        });
      }
      await expect(composer).toHaveValue(prefix + pinyin);
      await cdp.send("Input.insertText", { text: phrase });
    } finally {
      await cdp.detach();
    }
  } else {
    await page.keyboard.insertText(phrase);
  }

  const draft = prefix + phrase;
  await expect(composer).toHaveValue(draft);
  await expect.poll(height).toBe(singleLine);
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue(draft + "\n");
  await expect.poll(height).toBeGreaterThan(singleLine);
  await composer.press("Backspace");
  await expect(composer).toHaveValue(draft);
  await expect.poll(height).toBe(singleLine);
  expect(await inspect.evaluate(read => read())).toEqual({ connected: true, unchanged: true, mutations: 0 });
  await inspect.dispose();

  await composer.fill("A long question that wraps in the composer. ".repeat(90));
  await expect.poll(height).toBe(200);
  expect(await composer.evaluate(element => element.scrollHeight)).toBeGreaterThan(200);
  await composer.fill("");
  await expect.poll(height).toBe(singleLine);
});

test("a wide display formula in a historical reply scrolls to its last term on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSession(page, messages.slice(0, 4));

  const transcript = page.locator("[data-chat-scroll-root]");
  const firstReply = transcript.locator('[data-chat-message-id="2"]');
  const lastReply = transcript.locator('[data-chat-message-id="4"]');
  const formula = firstReply.locator(".katex-display");
  await expect(lastReply.locator(".katex-mathml")).toHaveCount(40, { timeout: 15_000 });
  await expect(lastReply.getByRole("article")).toBeInViewport();
  await expect(formula).toBeAttached();
  await expect(formula).not.toBeInViewport();

  await page.keyboard.press("Alt+ArrowUp");
  await expect(transcript.locator('[data-turn-key="m1"]')).toBeInViewport();
  await expect(firstReply.getByRole("article")).toBeInViewport();
  await expect(formula).toBeInViewport();
  await expect.poll(() => formula.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeGreaterThan(0);
  const lastTerm = formula.locator(".katex-html").getByText("FormulaEnd", { exact: true });
  await expect(lastTerm).not.toBeInViewport();
  await formula.hover();
  await page.mouse.wheel(await formula.evaluate((element) => element.scrollWidth), 0);
  await expect.poll(() => formula.evaluate((element) =>
    Math.abs(element.scrollWidth - element.clientWidth - element.scrollLeft),
  )).toBeLessThanOrEqual(1);
  await expect(lastTerm).toBeInViewport();
  await expect.poll(() => lastTerm.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    return element.contains(hit);
  })).toBe(true);
});

const tallMessages = Array.from({ length: 12 }, (_, index) => {
  const user = index % 2 === 0;
  const tallEquation = index === 1
    ? "$$\n\\frac{\\frac{a_1}{b_1}}{\\frac{c_1}{d_1}} = \\frac{a_1 d_1}{b_1 c_1}\n$$\n\n"
    : "";
  const filler = Array.from({ length: 12 }, (_, line) =>
    `Line ${line} of the surrounding derivation.`,
  ).join("\n\n");
  return {
    id: index + 1,
    session_id: sessionId,
    parent_message_id: index || null,
    role: user ? "user" : "assistant",
    capability: "mastery_path",
    content: user ? `Question ${index / 2 + 1}` : `Derivation ${(index + 1) / 2}\n\n${tallEquation}${filler}`,
    events: [],
    attachments: [],
    created_at: 1,
  };
});

test("a tall display formula leaves the wheel to the transcript", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  await openSession(page, tallMessages);

  const transcript = page.locator("[data-chat-scroll-root]");
  const formula = transcript.locator('[data-chat-message-id="2"] .katex-display');
  // Reopening a saved course lands on its latest turn. Revisit the historical
  // equation before testing what receives a wheel event over its contents.
  await expect(transcript.locator('[data-chat-message-id="12"]')).toBeAttached();
  await formula.scrollIntoViewIfNeeded();
  await expect(formula).toBeInViewport();
  await expect(formula).toHaveCSS("overflow-y", "hidden");

  // The equation is drawn whole inside its own box, not clipped by the hidden axis.
  await expect.poll(() => formula.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const inner = element.querySelector(".katex-html");
    if (!inner) return false;
    const bounds = inner.getBoundingClientRect();
    return bounds.top >= box.top - 1 && bounds.bottom <= box.bottom + 1;
  })).toBe(true);

  const before = await transcript.evaluate((element) => element.scrollTop);
  await formula.hover();
  await page.mouse.wheel(0, 240);
  await expect.poll(() => transcript.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before);
  await expect.poll(() => formula.evaluate((element) => element.scrollTop)).toBe(0);
});

