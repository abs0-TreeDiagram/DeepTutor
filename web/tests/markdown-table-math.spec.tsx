import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RichMarkdownRenderer from "@/components/common/RichMarkdownRenderer";
import RichInlineMarkdown from "@/components/common/RichInlineMarkdown";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const boundary = [
  "| 类型 | 形式 | 名称 |",
  "| --- | --- | --- |",
  "| 第一类 | $u\\big|_{\\partial\\Omega}=g$ | Dirichlet |",
  "| 第二类 | $\\partial_\\nu u\\big|_{\\partial\\Omega}=g$ | Neumann |",
  "| 第三类 | $\\partial_\\nu u+b\\,u\\big|_{\\partial\\Omega}=g$ | Robin |",
].join("\n");

const formulas = (root: ParentNode) =>
  Array.from(root.querySelectorAll('annotation[encoding="application/x-tex"]'), el => el.textContent);

it("keeps each boundary condition and its name in the correct cells during streaming", async () => {
  const view = render(<RichMarkdownRenderer content={boundary.slice(0, -22)} enableMath />);
  await waitFor(() => expect(formulas(view.container)).toHaveLength(2));
  view.rerender(<RichMarkdownRenderer content={boundary} enableMath />);
  await waitFor(() => expect(formulas(view.container)).toHaveLength(3));
  const rows = [...view.container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
  expect(rows.map(row => row.cells.length)).toEqual([3, 3, 3]);
  expect(rows.map(row => row.cells[2].textContent)).toEqual(["Dirichlet", "Neumann", "Robin"]);
  expect(rows.flatMap(row => formulas(row.cells[1]))).toEqual([
    "u\\big|_{\\partial\\Omega}=g",
    "\\partial_\\nu u\\big|_{\\partial\\Omega}=g",
    "\\partial_\\nu u+b\\,u\\big|_{\\partial\\Omega}=g",
  ]);
  expect(view.container.querySelector(".katex-error")).toBeNull();
});

it("preserves the exact TeX for absolute values, norms, probabilities and array alignment", async () => {
  const content = [
    "Quantity $|x|$ | Description",
    ":--- | ---:",
    "$\\|x\\|$ and $\\left|y\\right|$ | lengths",
    "$P(A|B)$ | conditional",
    "| \\(u\\big|_x\\) | \\(|y|\\) |",
    "$\\begin{array}{c|c}a&b\\end{array}$ | array",
    "Which formula applies?",
  ].join("\n");
  const { container } = render(<RichInlineMarkdown content={content} />);
  await waitFor(() => expect(formulas(container)).toEqual([
    "|x|", "\\|x\\|", "\\left|y\\right|", "P(A|B)", "u\\big|_x", "|y|",
    "\\begin{array}{c|c}a&b\\end{array}",
  ]));
  expect(container.querySelector("table")?.textContent).not.toContain("Which formula applies?");
  expect(container.querySelector(".katex-error")).toBeNull();
});

it("does not merge currency cells, or alter literal pipes and code examples", async () => {
  const content = [
    "The value is $|x|$.",
    "",
    "| A | B |",
    "|---|---|",
    "| $5 | $10 |",
    "| a\\|b | plain |",
    "| `a\\|b` | code |",
    "",
    "```md",
    boundary,
    "```",
  ].join("\n");
  const { container } = render(<RichInlineMarkdown content={content} />);
  await waitFor(() => expect(formulas(container)).toEqual(["|x|"]));
  expect([...container.querySelectorAll("td")].map(cell => cell.textContent))
    .toEqual(["$5", "$10", "a|b", "plain", "a|b", "code"]);
  expect(container.querySelector("pre")?.textContent?.trim()).toBe(boundary);
});
