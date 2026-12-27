import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ModuleOutline } from "@/components/space/learning/ModuleOutline";
import { StudyOutline } from "@/components/space/learning/StudyOutline";
import { ensureLanguage, initI18n } from "@/i18n/init";
import { fetchObjectiveReport, type MasteryTopic, type ObjectiveReport } from "@/lib/learning-api";

vi.mock("@/lib/learning-api", () => ({ fetchObjectiveReport: vi.fn() }));
const i18n = initI18n("en");

const topic = {
  path_id: "math",
  name: "Maths",
  next: { knowledge_point_id: "a" },
  map: {
    counts: { total: 5, mastered: 0 },
    modules: [
      {
        id: "m1",
        name: "A",
        objective: "",
        mastered: 0,
        total: 2,
        knowledge_points: [
          { id: "a", name: "Signs", type: "memory", assessment_capacity: 1 },
          { id: "b", name: "Roots", type: "procedure", assessment_capacity: 3 },
        ],
      },
      {
        id: "m2",
        name: "B",
        objective: "",
        mastered: 0,
        total: 3,
        knowledge_points: [
          { id: "c", name: "Terms", type: "memory", assessment_capacity: 5 },
          { id: "d", name: "Proof", type: "concept", assessment_capacity: null },
          { id: "e", name: "Pairs", type: "memory" },
        ],
      },
    ],
  },
} as MasteryTopic;

const props = {
  topic,
  zh: false,
  revision: 1,
  selectedId: null,
  onSelect: vi.fn(),
  onOverride: vi.fn(),
};

it("opens optional projects independently and excludes them from main estimates", () => {
  const course = structuredClone(topic);
  const module = course.map.modules[0];
  module.knowledge_points.push({
    ...module.knowledge_points[0],
    id: "b1",
    name: "Investigate",
    project: { review: false },
  });
  const view = render(<ModuleOutline {...props} topic={course} />);
  expect(screen.getByText("Est. 4 questions")).toBeInTheDocument();
  const link = screen.getByRole("link", { name: /Investigate/ });
  expect(link).toHaveAttribute("target", "_blank");
  expect(link.getAttribute("href")).toContain("/learning/mastery/math/projects/b1");
  view.rerender(<StudyOutline topic={course} selection={{profile_id: "profile", model_id: "tutor"}} currentPointId="a" collapsed={false} onToggleCollapsed={vi.fn()} />);
  expect(screen.getByRole("link", { name: /Investigate/ }).getAttribute("href")).toContain("model=tutor");
});

it("shows estimates for complete modules and only subtotals for mixed modules", () => {
  render(<ModuleOutline {...props} />);
  expect(screen.getByText("1 question")).toBeInTheDocument();
  expect(screen.getByText("3 questions")).toBeInTheDocument();
  expect(screen.getByText("Est. 4 questions")).toBeInTheDocument();
  expect(screen.getByText("5 questions (subtotal)")).toBeInTheDocument();
  expect(screen.getAllByTitle("Minimum independent attempts to pass")).toHaveLength(3);
});

it("uses the same counts in the study sidebar", async () => {
  await ensureLanguage("zh");
  await i18n.changeLanguage("zh");
  try {
    render(<StudyOutline topic={topic} currentPointId="a" collapsed={false} onToggleCollapsed={vi.fn()} />);
    expect(screen.getByText("1 题")).toBeInTheDocument();
    expect(screen.getByText("预计 4 题")).toBeInTheDocument();
    expect(screen.getByText("已设题量小计 5 题")).toBeInTheDocument();
  } finally {
    await act(async () => { await i18n.changeLanguage("en"); });
  }
});

it("refreshes the report after confirmation and allows undo even after an assessed pass", async () => {
  const original: ObjectiveReport = {
    id: "a",
    name: "Signs",
    module_name: "A",
    status: "new",
    mastered: false,
    mastery_source: "",
    override_note: "",
    correct_count: 0,
    explanation: "",
    review: null,
    type: "memory",
    gate: "quantitative",
    mastery: 0,
    threshold: 0.9,
    attempts: [],
    errors: [],
    assessed_mastered: false,
  };
  const confirmed = { ...original, has_learner_override: true, mastered: true, mastery: 1 };
  vi.mocked(fetchObjectiveReport)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({ ...confirmed, mastery_source: "learner" })
    .mockResolvedValueOnce({ ...confirmed, mastery_source: "system", assessed_mastered: true })
    .mockResolvedValueOnce({ ...original, mastery_source: "system", assessed_mastered: true, mastered: true, mastery: 1 });
  const outline = (revision: number) => <ModuleOutline {...props} selectedId="a" revision={revision} />;
  const view = render(outline(1));
  fireEvent.click(await screen.findByRole("button", { name: /I already know/ }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Confirm mastery" })); });
  expect(props.onOverride).toHaveBeenCalledWith("a", true, "");
  view.rerender(outline(2));
  expect(await screen.findByText("100%")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Return to assessment" })).toBeInTheDocument();
  view.rerender(outline(3));
  const undo = await screen.findByRole("button", { name: "Undo confirmation" });
  await act(async () => { fireEvent.click(undo); });
  expect(props.onOverride).toHaveBeenLastCalledWith("a", false, "");
  view.rerender(outline(4));
  await waitFor(() => expect(screen.queryByText("Undo confirmation")).toBeNull());
  expect(screen.getByText("100%")).toBeInTheDocument();
});
