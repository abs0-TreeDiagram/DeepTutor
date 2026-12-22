import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { emptyLearningIndex } from "./fixtures/learning-index";
import { sourceModuleInventory } from "./fixtures/modules";

const session = "thinking-session";
const topic = "thinking-topic";
const marker = "Synthetic working";
const answer = "The derivative is two.";
const chunk = {
  call_id: "round",
  call_kind: "agent_loop_round",
  trace_kind: "llm_chunk",
  call_state: "running",
};

async function start(page: Page, show: boolean) {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket("**/*", (ws) => {
    ws.onMessage((raw) => {
      const command = JSON.parse(String(raw));
      if (["message", "start_turn"].includes(command.type)) socket = ws;
    });
  });
  const routes: Record<string, unknown> = {
    "/api/settings/display": show ? { show_model_thinking: true } : {},
    "/api/settings/ui": { language: "en" },
    "/api/settings": { ui: { language: "en" }, catalog: [] },
    "/api/settings/llm-options": {
      active: { profile_id: "p", model_id: "m" },
      options: [
        {
          profile_id: "p",
          model_id: "m",
          profile_name: "Mock",
          model_name: "Mock",
          model: "mock",
          provider: "mock",
          is_active_default: true,
        },
      ],
    },
    "/api/auth/status": { enabled: false, authenticated: true, role: "admin", is_admin: true },
    "/api/modules": sourceModuleInventory,
    "/api/dashboard/learning-index": emptyLearningIndex,
    "/api/partners": [],
    "/api/partner-groups": [],
    "/api/mastery-paths/notes": { entries: [], catalog: [] },
    ["/api/mastery-paths/topics/" + topic]: {
      path_id: topic,
      name: "Calculus",
      metadata: {},
      sources: [],
      next: {},
      map: { modules: [], counts: { mastered: 0, total: 1 } },
      reviews: [],
    },
    ["/api/mastery-paths/topics/" + topic + "/sessions"]: { sessions: [{ session_id: session }] },
    ["/api/sessions/" + session]: {
      session_id: session,
      preferences: {
        capability: "mastery_path",
        workspace_mode: "mastery_path",
        mastery_path_id: topic,
        mastery_session_mode: "study",
      },
      messages: [
        {
          id: 1,
          session_id: session,
          role: "assistant",
          parent_message_id: null,
          content: "Ready.",
          capability: "mastery_path",
          events: [],
          attachments: [],
          created_at: 1,
        },
      ],
    },
  };
  await page.route("**/api/**", (route) =>
    route.fulfill({ json: routes[new URL(route.request().url()).pathname] ?? {} }),
  );
  await page.goto("/learning/mastery/" + topic + "/sessions/" + session);
  const composer = page.locator("textarea:visible");
  await expect(page.getByText("Ready.", { exact: true })).toBeVisible();
  await composer.fill("Differentiate a linear function.");
  await composer.press("Enter");
  await expect.poll(() => !!socket).toBe(true);
  let seq = 0;
  function send(type: string, content: string, metadata: Record<string, unknown>) {
    socket!.send(
      JSON.stringify({
        protocol_version: "2.0",
        type,
        content,
        metadata,
        seq: ++seq,
        source: "chat",
        stage: "responding",
        timestamp: Date.now() / 1000,
        turn_id: "mock-turn",
        session_id: session,
      }),
    );
  }
  send("session", session, {});
  send("stage_start", "", {});
  send("progress", "", {
    ...chunk,
    trace_kind: "call_status",
    call_role: "thought",
    call_group: "react_round",
  });
  send("thinking", marker + " $x^2$.", chunk);
  return send;
}

for (const show of [true, false]) {
  test(
    "thinking " + (show ? "enabled" : "hidden by default") + " keeps the tool and answer",
    async ({ page }) => {
      const send = await start(page, show);
      const reply = page.locator('[data-chat-message-role="assistant"]').last();
      const thought = reply.getByText(marker, { exact: false });
      if (show) {
        await expect(thought.first()).toBeVisible();
      } else {
        await expect(reply).toContainText(/reasoning|exploring/i);
        await expect(thought).toHaveCount(0);
      }
      const tool = {
        call_id: "lookup",
        call_kind: "tool_planning",
        tool_name: "mastery_prepare_lesson",
        call_group: "tool_call",
        call_state: "running",
      };
      send("tool_call", "mastery_prepare_lesson", tool);
      await expect(reply.getByText(/mastery prepare lesson/i).first()).toBeVisible();
      // The sequenced tool event confirms that the reasoning chunk has arrived.
      if (!show) await expect(thought).toHaveCount(0);
      send("tool_result", "Course material", { ...tool, call_state: "complete" });
      send("content", answer, { ...chunk, call_id: "answer" });
      send("done", "", { status: "completed", user_message_id: 2, assistant_message_id: 3 });
      await expect(reply.getByText(answer).first()).toBeVisible();
      if (!show) await expect(thought).toHaveCount(0);
    },
  );
}

test("benchmark 300 thinking chunks", async ({ page }) => {
  test.skip(!process.env.DT_MEASURE_THINKING, "Opt-in production performance audit");
  const send = await start(page, false);
  const reply = page.locator('[data-chat-message-role="assistant"]').last();
  await expect(reply).toContainText(/reasoning|exploring/i);
  const cpu = await page.context().newCDPSession(page);
  await cpu.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await cpu.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
    );
  const before = await metrics();
  for (let i = 1; i < 300; i++) {
    send("thinking", i % 10 === 0 ? " $x^2$." : " word", chunk);
    if (i % 5 === 0) await new Promise((resolve) => setTimeout(resolve, 30));
  }
  send("content", answer, chunk);
  send("done", "", { status: "completed", user_message_id: 2, assistant_message_id: 3 });
  await expect(reply.getByText(answer).first()).toBeVisible({ timeout: 15000 });
  const after = await metrics();
  console.log(
    "THINKING-BENCH",
    Object.fromEntries(
      ["TaskDuration", "ScriptDuration", "LayoutDuration", "LayoutCount", "RecalcStyleCount"].map(
        (k) => [k, after[k] - before[k]],
      ),
    ),
  );
});
