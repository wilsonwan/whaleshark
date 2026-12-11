import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vite-plus/test";
import { highlight } from "../markdown/highlight";
import { DiffView } from "./DiffView";
import type { Hunk } from "./model";

function hunk(oldStart: number, newStart: number, lines: string[]): Hunk {
  return {
    oldStart,
    newStart,
    lines: lines.map((line) => ({
      kind: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "context",
      text: line.slice(1),
    })),
  };
}

const sample = [
  hunk(84, 84, [" async reconnect() {", "-  await sleep(2000);", '+  const delay = "x";', " }"]),
  hunk(118, 126, [" getStatus() {", "-  return 1;", "+  return 2;"]),
];

const rows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-line]")];
/** A row's number and sign, as drawn. */
const gutter = (row: HTMLElement) => row.firstElementChild!.textContent;
const text = (row: HTMLElement) => row.lastElementChild!.textContent;

const highlighted = (root: ParentNode) =>
  vi.waitFor(
    () => {
      if (!root.querySelector("[data-highlighted]")) throw new Error("Not highlighted yet");
    },
    { timeout: 10_000 },
  );

const many = (count: number) => [
  hunk(
    1,
    1,
    Array.from({ length: count }, (_, index) => `+line ${index + 1}`),
  ),
];

describe("the diff view", () => {
  test("shows each hunk under its header, in order", () => {
    const { container } = render(<DiffView path="a.zorb" hunks={sample} />);
    const headers = screen.getAllByText(/^@@/);
    expect(headers.map((header) => header.textContent)).toEqual([
      "@@ -84,3 +84,3 @@",
      "@@ -118,2 +126,2 @@",
    ]);
    expect(headers[0]!.parentElement!.className).toContain("bg-diff-hunk");
    expect(headers[0]!.parentElement!.className).toContain("text-diff-hunk-fg");
    expect(rows(container)).toHaveLength(7);
  });

  test("numbers context and added lines from the new side, and removed lines from the old", () => {
    const { container } = render(<DiffView path="a.zorb" hunks={sample} />);
    expect(rows(container).map(gutter)).toEqual([
      "84 ",
      "85−",
      "85+",
      "86 ",
      "126 ",
      "119−",
      "127+",
    ]);
    const [context, removed, added] = rows(container);
    expect(context!.className).toContain("bg-elevated");
    expect(removed!.className).toContain("bg-diff-del");
    expect(added!.className).toContain("bg-diff-add");
    const number = added!.firstElementChild!.firstElementChild!;
    expect(number.className).toContain("text-subtle");
    expect(number.className).toContain("text-right");
    expect(added!.firstElementChild!.className).toContain("select-none");
    expect(added!.firstElementChild!.className).toContain("sticky");
    expect(added!.querySelector('[aria-hidden="true"]')!.className).toContain("text-diff-add-fg");
    expect(removed!.querySelector('[aria-hidden="true"]')!.className).toContain("text-diff-del-fg");
  });

  test('a screen reader hears "added" or "removed" for a changed line, not the sign', () => {
    const { container } = render(<DiffView path="a.zorb" hunks={sample} />);
    const [context, removed, added] = rows(container);
    const spoken = (row: HTMLElement) => row.querySelector(".sr-only")?.textContent ?? null;
    expect(spoken(context!)).toBeNull();
    expect(spoken(removed!)).toBe("removed ");
    expect(spoken(added!)).toBe("added ");
    expect(removed!.querySelector(".sr-only")!.className).toContain("select-none");
  });

  test("a file in a known language is highlighted with the code block classes", async () => {
    const { container } = render(<DiffView path="src/tunnel.ts" hunks={sample} />);
    await highlighted(container);
    const [, , added] = rows(container);
    expect(added!.querySelector(".text-syn-kw")?.textContent).toBe("const");
    expect(added!.querySelector(".text-syn-str")?.textContent).toContain("x");
    expect(text(added!)).toBe('  const delay = "x";');
    expect(rows(container)[1]!.querySelector(".text-syn-kw")?.textContent).toBe("await");
  });

  test("a file the highlighter does not know is drawn as plain text", async () => {
    const { container } = render(<DiffView path="fixtures/a.zorb" hunks={sample} />);
    // The highlighter answers, in its own time, that it does not know the language.
    const sides = [
      ' async reconnect() {\n  const delay = "x";\n }\n getStatus() {\n  return 2;',
      " async reconnect() {\n  await sleep(2000);\n }\n getStatus() {\n  return 1;",
    ];
    for (const side of sides) await expect(highlight("zorb", side)).resolves.toBeNull();
    await act(async () => {});
    expect(container.querySelector("[data-highlighted]")).toBeNull();
    expect(container.querySelector("[class*='text-syn-']")).toBeNull();
    expect(container.querySelector(".text-primary")).toBeTruthy();
    expect(text(rows(container)[2]!)).toBe('  const delay = "x";');
  });

  test("a row whose tokens do not join back to its text is drawn plain, and no row shows another's", async () => {
    const texts = ["const a = 1;", "const b = 2;\nconst c = 3;", "const d = 4;", "const e = 5;"];
    const { container } = render(
      <DiffView
        path="a.ts"
        hunks={[
          hunk(
            1,
            1,
            texts.map((line) => `+${line}`),
          ),
        ]}
      />,
    );
    await highlighted(container);
    const drawn = rows(container);
    expect(drawn.map(text)).toEqual(texts);
    expect(drawn[0]!.querySelector(".text-syn-kw")).toBeTruthy();
    expect(drawn[1]!.querySelector("[class*='text-syn-']")).toBeNull();
  });

  test("a tab keeps its width, and lines do not wrap", () => {
    const { container } = render(<DiffView path="a.zorb" hunks={[hunk(1, 1, ["+\tindented"])]} />);
    const line = rows(container)[0]!.lastElementChild!;
    expect(line.textContent).toBe("\tindented");
    expect(line.className).toContain("whitespace-pre");
    expect(container.querySelector(".overflow-x-auto")).toBeTruthy();
  });

  test('shows its first 20 lines, then "Show N more lines" shows the rest', async () => {
    const { container } = render(<DiffView path="a.zorb" hunks={many(152)} />);
    expect(rows(container)).toHaveLength(20);
    const more = screen.getByRole("button", { name: "Show 132 more lines" });
    more.focus();
    await userEvent.keyboard("{Enter}");
    // The button goes, and focus stays in the diff.
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Diff of a.zorb" }));
    expect(rows(container)).toHaveLength(152);
    expect(screen.queryByRole("button", { name: /more line/ })).toBeNull();
    expect(screen.queryByText(/not shown/)).toBeNull();
  });

  test("a diff of 20 lines or fewer has no button", () => {
    render(<DiffView path="a.zorb" hunks={many(20)} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("shows at most 2,000 lines, and says how many are not shown", async () => {
    const { container } = render(<DiffView path="a.zorb" hunks={many(3240)} />);
    await userEvent.click(screen.getByRole("button", { name: "Show 1,980 more lines" }));
    expect(rows(container)).toHaveLength(2000);
    expect(text(rows(container).at(-1)!)).toBe("line 2000");
    expect(screen.getByText("1,240 lines not shown").className).toContain("text-muted");
  });

  test("the hidden part of a long diff is not drawn, and only parts on screen are highlighted", async () => {
    const observed: Array<{ target: Element; callback: IntersectionObserverCallback }> = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          observed.push({ target, callback: this.callback });
        }
        disconnect() {}
      },
    );
    try {
      const lines = Array.from({ length: 60 }, (_, index) => `+const a${index} = ${index};`);
      const { container } = render(<DiffView path="a.ts" hunks={[hunk(1, 1, lines)]} />);
      await userEvent.click(screen.getByRole("button", { name: "Show 40 more lines" }));
      expect(observed.length).toBe(3);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(container.querySelector("[data-highlighted]")).toBeNull();
      // The second part comes into view.
      const second = observed[1]!;
      second.callback(
        [{ isIntersecting: true, target: second.target } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      await highlighted(container);
      const blocks = [...container.querySelectorAll("[data-line]")].map((row) => row.parentElement);
      const lit = new Set(blocks.filter((block) => block?.hasAttribute("data-highlighted")));
      expect(lit.size).toBe(1);
      expect([...lit][0]).toBe(second.target);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
