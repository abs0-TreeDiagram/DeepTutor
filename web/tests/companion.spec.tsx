import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { domAnimation, LazyMotion } from "framer-motion";
import { beforeEach, expect, it, vi } from "vitest";
import AnswerModeMenu from "@/components/chat/home/AnswerModeMenu";
import SideChatResponderMenu from "@/components/chat/home/SideChatResponderMenu";
import { CompanionSettingCard } from "@/components/space/CompanionSetting";
import { initI18n } from "@/i18n/init";
import { invalidateClientCache } from "@/lib/client-cache";
import { DITO, sameResponder, responderFromPreferences, sideChatTurnConfig } from "@/lib/side-chat";

const fixtures = vi.hoisted(() => ({
  partners: [{ name: "Ada", partner_id: "ada", description: "Mathematician" }],
  fetch: vi.fn(),
}));
vi.mock("@/hooks/usePartnerRoster", () => ({
  usePartnerRoster: () => ({ partners: fixtures.partners, loading: false, error: false }),
  refreshPartnerRoster: vi.fn(),
}));
vi.mock("@/hooks/usePartnerGroups", () => ({ usePartnerGroups: () => ({ groups: [] }) }));
vi.mock("@/lib/personas-api", () => ({ listPersonas: async () => [] }));
vi.mock("@/lib/api", async original => ({
  ...(await original<typeof import("@/lib/api")>()),
  apiFetch: fixtures.fetch,
  apiUrl: (path: string) => path,
  asJsonOrThrow: async (value: unknown) => value,
}));
initI18n("en");

beforeEach(() => {
  invalidateClientCache("deeptutor:companion-changed");
  fixtures.fetch.mockReset().mockResolvedValue({ selection: "@partner:ada", agreement: "Be concise" });
});

it("keeps a private agreement on its own partner when switching the account default", async () => {
  render(<CompanionSettingCard />);
  const selector = screen.getByRole("combobox", { name: "Default companion" });
  await waitFor(() => expect(selector).toHaveValue("@partner:ada"));
  expect(screen.getByRole("textbox")).toHaveValue("Be concise");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Short examples" } });
  fixtures.fetch.mockResolvedValueOnce({ selection: "@partner:ada", agreement: "Short examples" });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(selector).toBeEnabled());
  expect(JSON.parse(fixtures.fetch.mock.calls.at(-1)?.[1].body)).toEqual({
    selection: "@partner:ada", agreement: "Short examples",
  });
  fixtures.fetch.mockResolvedValueOnce({ selection: "@dito", agreement: "" });
  fireEvent.change(selector, { target: { value: "@dito" } });
  await waitFor(() => expect(selector).toHaveValue("@dito"));
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(JSON.parse(fixtures.fetch.mock.calls.at(-1)?.[1].body)).toEqual({ selection: "@dito" });
});

it("changes the current conversation voice without invoking a handoff", async () => {
  const onChange = vi.fn();
  render(
    <LazyMotion features={domAnimation}>
      <AnswerModeMenu placement="up" persona={{ value: "", onChange }} />
    </LazyMotion>
  );
  const trigger = screen.getByRole("button", { name: /^Preferences/ });
  fireEvent.click(trigger);
  const group = screen.getByRole("group", { name: "Companion for this conversation" });
  await waitFor(() => expect(within(group).getByText("Use account setting (Ada)")).toBeVisible());
  fireEvent.click(within(group).getByText("No companion"));
  expect(onChange).toHaveBeenCalledWith("@none");
  expect(fixtures.fetch.mock.calls.every(([, init]) => init.method !== "PUT")).toBe(true);
});

it("keeps the parent conversation available when choosing a companion in a side chat", async () => {
  const onChange = vi.fn();
  render(<SideChatResponderMenu value={DITO} agents={[]} aboutConversation onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: /^Answered by/ }));
  const group = screen.getByRole("group", { name: "Companion for this conversation" });
  fireEvent.click(within(group).getByText("Ada"));
  const responder = responderFromPreferences({ persona: "@partner:ada" });
  expect(onChange).toHaveBeenCalledWith(responder);
  expect(sameResponder(responder, DITO)).toBe(false);
  const config = sideChatTurnConfig({ responder, parentSessionId: "main", leafMessageId: 42 });
  expect(config.answer_by).toBe("");
  expect(config.selection_tutor_context).toMatchObject({ parent_session_id: "main" });
});
