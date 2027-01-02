import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import TutorReferences from "@/components/chat/home/TutorReferences";
import type { StreamEvent } from "@/features/chat/model/protocol";

vi.mock("@/lib/api", () => ({ apiUrl: (url: string) => url }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/chat/home/MasterySourcePresentation", () => ({
  MasterySourcePages: ({ pages }: {pages: {preview_url:string}[]}) => <p>{pages[0].preview_url}</p>,
}));

function sources(rows: unknown[]): StreamEvent {
  return {
    type: "sources", source: "chat", stage: "responding", content: "",
    timestamp: 1, metadata: { sources: rows },
  };
}

const web = { type: "tutor_citation", number: 2, kind: "web", title: "Proof", url: "https://example.org/proof" };
const page = {
  type: "tutor_citation", number: 3, kind: "document", title: "notes.pdf", page: 7,
  url: "/api/knowledge-bases/k/files/notes.pdf#page=7",
  preview_url: "/api/knowledge-bases/k/source-page?source_path=notes.pdf&page=7&source_hash=abc",
};

describe("reply references", () => {
  it("displays only accepted citations, once, and opens the corresponding versioned page on demand", async () => {
    const event = sources([web, page, { ...web, type: "web", url: "https://uncited.example.org" }]);
    const { rerender } = render(<TutorReferences events={[event, event]} />);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link")).toHaveAttribute("href", web.url);
    expect(screen.queryByText(page.preview_url)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /notes.pdf/ }));
    expect(await screen.findByText(page.preview_url)).toBeVisible();
    rerender(<TutorReferences events={[sources([web])]} />);
    expect(screen.queryByText(page.preview_url)).toBeNull();
  });

  it("rejects unsafe or malformed links including arbitrary authenticated preview routes", () => {
    render(<TutorReferences events={[sources([
      { ...web, url: "javascript:alert(0)" },
      { ...web, url: "file:///private" },
      { ...web, url: "https://secret@host.invalid/path" },
      { ...page, url: "/api/knowledge-bases/k/files/../delete" },
      { ...page, preview_url: "/api/settings" },
      { ...page, preview_url: "/api/knowledge-bases/b/source-page?x=1" },
    ])]} />);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("makes a settled grade page accessible without an inline marker", () => {
    render(<TutorReferences citations={[{ ...page, preview_url: undefined, number: undefined }]} />);
    expect(screen.getByRole("link", { name: /notes.pdf/ })).toHaveAttribute("href", page.url);
  });
});
