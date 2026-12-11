import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import type { FileChange, Hunk } from "../diff/model";
import { T0 } from "../test/sessions";
import { toolItem } from "../test/timeline";
import { TimelineEntry } from "./Items";
import type { ToolStatus } from "./model";

const lines = (added: number, removed: number): Hunk => ({
  oldStart: 1,
  newStart: 1,
  lines: [
    ...Array.from({ length: removed }, (_, i) => ({ kind: "removed" as const, text: `old ${i}` })),
    ...Array.from({ length: added }, (_, i) => ({ kind: "added" as const, text: `new ${i}` })),
  ],
});

const changes: FileChange[] = [
  { change: "modified", path: "packages/ssh/src/tunnel.ts", binary: false, hunks: [lines(48, 12)] },
  { change: "added", path: "test/reconnect.test.ts", binary: false, hunks: [lines(1, 0)] },
  { change: "deleted", path: "src/fixed-retry.ts", binary: false, hunks: [lines(0, 6)] },
  {
    change: "renamed",
    oldPath: "src/retry.ts",
    path: "src/backoff.ts",
    binary: false,
    hunks: [lines(1, 1)],
  },
  { change: "renamed", oldPath: "docs/a.md", path: "docs/b.md", binary: false, hunks: [] },
  { change: "added", path: "fixtures/drop.pcap", binary: true },
];

function draw(status: ToolStatus = "done", list = changes) {
  return render(
    <TimelineEntry
      item={toolItem(1, { kind: "edit", changes: list }, status)}
      header={false}
      now={T0}
    />,
  );
}

const cards = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("article > div")];

describe("edit cards", () => {
  test("one card per file change, in order, each on --bg-elevated with a header on --bg-surface", () => {
    const { container } = draw();
    expect(screen.getByRole("article", { name: "Edited 6 files" })).toBeTruthy();
    const all = cards(container);
    expect(all).toHaveLength(6);
    for (const card of all) {
      for (const name of ["bg-elevated", "border-line", "rounded-lg"]) {
        expect(card.className).toContain(name);
      }
      expect(card.firstElementChild!.className).toContain("bg-surface");
    }
    expect(all.map((card) => card.querySelector("[data-path]")!.textContent)).toEqual([
      "packages/ssh/src/tunnel.ts",
      "test/reconnect.test.ts",
      "src/fixed-retry.ts",
      "src/retry.ts → src/backoff.ts",
      "docs/a.md → docs/b.md",
      "fixtures/drop.pcap",
    ]);
  });

  test.each([
    ["running", ["Editing", "Creating", "Deleting", "Renaming"]],
    ["done", ["Edited", "Created", "Deleted", "Renamed"]],
  ] as const)("when %s, each change has its verb", (status, verbs) => {
    const { container } = draw(status);
    const shown = cards(container).map((card) => card.firstElementChild!.textContent);
    for (const [index, verb] of verbs.entries())
      expect(shown[index]).toMatch(new RegExp(`^${verb}`));
  });

  test("the header shows the counts, the path is cut from the start, and the name says it all", () => {
    const { container } = draw();
    const header = screen.getByRole("button", {
      name: "Edited packages/ssh/src/tunnel.ts, 48 lines added, 12 removed, done",
    });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(header.textContent).toContain("+48");
    expect(header.textContent).toContain("−12");
    expect(header.querySelector(".text-diff-add-fg")!.textContent).toBe("+48");
    expect(header.querySelector(".text-diff-del-fg")!.textContent).toBe("−12");
    const path = header.querySelector("[data-path]")!;
    expect(path.getAttribute("dir")).toBe("rtl");
    expect(path.className).toContain("truncate");
    expect(path.className).toContain("font-code");
    expect(cards(container)[3]!.firstElementChild!.getAttribute("aria-label")).toBe(
      "Renamed src/retry.ts to src/backoff.ts, 1 line added, 1 removed, done",
    );
  });

  test("diffs start open, except for a deleted file, and the header opens and closes them", async () => {
    const { container } = draw();
    const [modified, added, deleted] = cards(container);
    expect(modified!.querySelectorAll("[data-line]")).toHaveLength(20);
    expect(added!.querySelectorAll("[data-line]")).toHaveLength(1);
    expect(deleted!.querySelectorAll("[data-line]")).toHaveLength(0);
    const deletedHeader = screen.getByRole("button", { name: /^Deleted src\/fixed-retry.ts/ });
    expect(deletedHeader.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(deletedHeader);
    expect(deletedHeader.getAttribute("aria-expanded")).toBe("true");
    expect(deleted!.querySelectorAll("[data-line]")).toHaveLength(6);
    const modifiedHeader = screen.getByRole("button", { name: /^Edited packages/ });
    await userEvent.click(modifiedHeader);
    expect(modifiedHeader.getAttribute("aria-expanded")).toBe("false");
    expect(modified!.querySelectorAll("[data-line]")).toHaveLength(0);
    expect(document.getElementById(modifiedHeader.getAttribute("aria-controls")!)!.hidden).toBe(
      true,
    );
  });

  test('a binary change shows "Binary file", and a rename with no hunks has no body', () => {
    const { container } = draw();
    const binary = cards(container)[5]!;
    expect(binary.textContent).toContain("Binary file");
    expect(screen.getByText("Binary file").className).toContain("text-muted");
    expect(binary.textContent).not.toContain("+");
    expect(
      screen.getByRole("button", { name: "Created fixtures/drop.pcap, binary file, done" }),
    ).toBeTruthy();
    const rename = cards(container)[4]!;
    expect(rename.children).toHaveLength(1);
    expect(rename.querySelector("button")).toBeNull();
    // Named once, by words only a screen reader reads.
    expect(rename.querySelector(".sr-only")!.textContent).toBe(
      "Renamed docs/a.md to docs/b.md, done",
    );
    expect(rename.querySelector("[data-path]")!.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  test.each([
    ["failed", null],
    ["declined", "Declined"],
    ["cancelled", "Cancelled"],
  ] as const)("a %s edit keeps its diff and its header says so", (status, word) => {
    const { container } = draw(status, [changes[0]!]);
    const card = cards(container)[0]!;
    expect(card.querySelectorAll("[data-line]").length).toBeGreaterThan(0);
    expect(card.querySelector("svg")!.getAttribute("data-status")).toBe(status);
    if (word) expect(card.firstElementChild!.textContent).toContain(word);
  });
});
