import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { QuizSettingsMenu } from "@/components/space/learning/QuizSettingsMenu";
import { masteryQuizSettings, type MasteryQuizSettings } from "@/lib/learning-api";
import { notify } from "@/lib/notifications";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (message: string) => message }),
}));
vi.mock("@/lib/learning-api", () => ({ masteryQuizSettings: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notify: vi.fn() }));

beforeEach(() => {
  const courses = new Map<string, MasteryQuizSettings>();
  vi.mocked(masteryQuizSettings).mockReset().mockImplementation(async (id, patch) => {
    if (patch) courses.set(id, patch);
    return courses.get(id) ?? { strict: true, difficulty: "medium" };
  });
});

const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Question preferences" }));

it("saves each course independently and supports clearing difficulty", async () => {
  const { rerender } = render(<QuizSettingsMenu key="a" pathId="a" />);
  expect(masteryQuizSettings).not.toHaveBeenCalled();
  toggle();
  const strict = await screen.findByRole("switch");
  expect(strict).toBeChecked();
  expect(screen.getByText("Medium")).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(strict);
  await waitFor(() => expect(strict).not.toBeChecked());
  fireEvent.click(screen.getByText("Hard"));
  await waitFor(() => expect(screen.getByText("Hard")).toHaveAttribute("aria-pressed", "true"));
  fireEvent.click(screen.getByText("Hard"));
  await screen.findByText("The tutor chooses the difficulty.");
  expect(masteryQuizSettings).toHaveBeenLastCalledWith("a", { strict: false, difficulty: null });
  fireEvent.keyDown(strict, { key: "Escape" });
  expect(screen.queryByRole("region")).toBeNull();
  rerender(<QuizSettingsMenu key="b" pathId="b" />);
  toggle();
  expect(await screen.findByRole("switch")).toBeChecked();
  rerender(<QuizSettingsMenu key="a" pathId="a" />);
  toggle();
  expect(await screen.findByRole("switch")).not.toBeChecked();
  expect(screen.getByText("The tutor chooses the difficulty.")).toBeVisible();
});

it("lets the learner retry loading and keeps the last saved setting after a failed write", async () => {
  vi.mocked(masteryQuizSettings).mockRejectedValueOnce(new Error());
  render(<QuizSettingsMenu pathId="a" />);
  toggle();
  fireEvent.click(await screen.findByText("Retry"));
  const strict = await screen.findByRole("switch");
  vi.mocked(masteryQuizSettings).mockRejectedValueOnce(new Error());
  fireEvent.click(strict);
  await waitFor(() => expect(strict).toBeEnabled());
  expect(strict).toBeChecked();
  expect(notify).toHaveBeenCalled();
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("region")).toBeNull();
});
