import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vite-plus/test";
import { highlight } from "../markdown/highlight";
import { DiffView, splitRows } from "./DiffView";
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

  test("a hunk whose place in the file is not known has no header and no line numbers", () => {
    const { container } = render(
      <DiffView path="a.zorb" hunks={[hunk(0, 0, [" same", "-old", "+new"])]} />,
    );
    expect(screen.queryByText(/^@@/)).toBeNull();
    expect(rows(container).map(gutter)).toEqual([" ", "−", "+"]);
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
      vi.useFakeTimers();
      const lines = Array.from({ length: 60 }, (_, index) => `+const a${index} = ${index};`);
      const { container } = render(<DiffView path="a.ts" hunks={[hunk(1, 1, lines)]} />);
      fireEvent.click(screen.getByRole("button", { name: "Show 40 more lines" }));
      expect(observed.length).toBe(3);
      await act(async () => {
        await highlight("ts", "const ready = true;");
        await vi.advanceTimersByTimeAsync(200);
      });
      vi.useRealTimers();
      expect(container.querySelector("[data-highlighted]")).toBeNull();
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
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("line selection", () => {
  const path = 'renamed/😀"x.zorb';
  const hunks = [hunk(9, 20, [" first", "-old", "+new", " last"]), hunk(41, 50, [" end"])];
  const button = (coordinate: string) =>
    screen.getByRole("button", { name: "Select " + coordinate });

  test("selects displayed old and new coordinates with the current path by pointer and keyboard", async () => {
    const onSelectLine = vi.fn();
    render(<DiffView path={path} hunks={hunks} onSelectLine={onSelectLine} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Select old line 9",
      "Select new line 20",
      "Select old line 10",
      "Select new line 21",
      "Select old line 11",
      "Select new line 22",
      "Select old line 41",
      "Select new line 50",
    ]);
    await userEvent.click(button("old line 9"));
    fireEvent.click(button("old line 10"), { shiftKey: true });
    button("new line 22").focus();
    await userEvent.keyboard("{Enter}");
    button("new line 21").focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onSelectLine.mock.calls).toEqual([
      [{ path, side: "old", line: 9 }],
      [{ path, side: "old", startLine: 9, line: 10 }],
      [{ path, side: "new", line: 22 }],
      [{ path, side: "new", startLine: 21, line: 22 }],
    ]);
  });

  test("never extends through omitted lines, across sides, to the same line or from an earlier file or diff", () => {
    const onSelectLine = vi.fn();
    const { rerender } = render(<DiffView path={path} hunks={hunks} onSelectLine={onSelectLine} />);
    const extend = (coordinate: string) => fireEvent.click(button(coordinate), { shiftKey: true });
    extend("old line 10");
    fireEvent.click(button("old line 9"));
    extend("old line 9");
    extend("new line 21");
    extend("old line 41");
    rerender(<DiffView path="b" hunks={hunks} onSelectLine={onSelectLine} />);
    extend("old line 10");
    fireEvent.click(button("old line 9"));
    rerender(<DiffView path="b" hunks={[...hunks]} onSelectLine={onSelectLine} />);
    extend("old line 10");
    expect(onSelectLine.mock.calls).toEqual([
      [{ path, side: "old", line: 9 }],
      [{ path: "b", side: "old", line: 9 }],
    ]);
  });

  test("withdrawing selection clears the previous anchor even if the same diff returns", () => {
    const onSelectLine = vi.fn();
    const diff = <DiffView path={path} hunks={hunks} onSelectLine={onSelectLine} />;
    const { rerender } = render(diff);
    fireEvent.click(button("old line 9"));
    rerender(<DiffView path={path} hunks={hunks} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(diff);
    fireEvent.click(button("old line 10"), { shiftKey: true });
    expect(onSelectLine).toHaveBeenCalledTimes(1);
  });

  test("ignores held keys, composition and second clicks, and allows Space", async () => {
    const onSelectLine = vi.fn();
    render(<DiffView path={path} hunks={hunks} onSelectLine={onSelectLine} />);
    const line = button("new line 20");
    fireEvent.keyDown(line, { key: "Enter", repeat: true });
    fireEvent.keyDown(line, { key: " ", isComposing: true });
    fireEvent.keyDown(line, { key: "x" });
    fireEvent.click(line, { detail: 2 });
    expect(onSelectLine).not.toHaveBeenCalled();
    line.focus();
    await userEvent.keyboard(" ");
    expect(onSelectLine.mock.calls).toEqual([[{ path, side: "new", line: 20 }]]);
  });

  test("offers only file coordinates in range on a valid path within 4096 UTF-8 bytes", () => {
    const limit = "😀".repeat(1024);
    const props = {
      hunks: [hunk(0, 2147483647, [" a", " b"]), hunk(1.5, 0, ["-x"])],
      onSelectLine: vi.fn(),
    };
    const { rerender } = render(<DiffView path={limit} {...props} />);
    expect(screen.getAllByRole("button")).toEqual([
      button("new line 2147483647"),
      button("old line 1"),
    ]);
    for (const invalid of [limit + "x", "../x", "a\0b"]) {
      rerender(<DiffView path={invalid} {...props} />);
      expect(screen.queryByRole("button")).toBeNull();
    }
  });

  test.each([-1, 0, 1.5, 2147483648, NaN, Infinity])(
    "a coordinate of %s never offers either side for selection",
    (coordinate) => {
      const onSelectLine = vi.fn();
      render(
        <DiffView
          path={path}
          hunks={[
            hunk(coordinate, coordinate, [" bad"]),
            hunk(1, 1, ["-removed"]),
            hunk(2, 2, ["+added"]),
          ]}
          onSelectLine={onSelectLine}
        />,
      );
      expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
        "Select old line 1",
        "Select new line 2",
      ]);
    },
  );

  test("selects across rendering blocks only after the lines are displayed", async () => {
    const onSelectLine = vi.fn();
    render(<DiffView path={path} hunks={many(21)} linesOmitted={1} onSelectLine={onSelectLine} />);
    fireEvent.click(button("new line 1"));
    expect(screen.queryByRole("button", { name: "Select new line 21" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show 1 more line" }));
    fireEvent.click(button("new line 21"), { shiftKey: true });
    expect(onSelectLine).toHaveBeenLastCalledWith({ path, side: "new", startLine: 1, line: 21 });
    expect(screen.queryByRole("button", { name: "Select new line 22" })).toBeNull();
  });
});

test("side by side pairs removed lines with the added lines after them", () => {
  const kinds = ["context", "removed", "removed", "added", "context", "added"] as const;
  expect(splitRows(kinds.map((kind) => ({ kind })))).toEqual([
    { old: 0, next: 0 },
    { old: 1, next: 3 },
    { old: 2, next: undefined },
    { old: 4, next: 4 },
    { old: undefined, next: 5 },
  ]);
  render(
    <DiffView
      path="a.ts"
      split
      hunks={[
        {
          oldStart: 4,
          newStart: 4,
          lines: [
            { kind: "removed", text: "before" },
            { kind: "added", text: "after" },
          ],
        },
      ]}
    />,
  );
  const [pair] = document.querySelectorAll("[data-pair]");
  expect(pair!.children[0]!.textContent).toBe("4−removed before");
  expect(pair!.children[1]!.textContent).toBe("4+added after");
});

test("side by side, a screen reader hears an unchanged line once while both copies stay selectable", () => {
  render(
    <DiffView
      path="a.ts"
      split
      hunks={[{ oldStart: 1, newStart: 1, lines: [{ kind: "context", text: "same" }] }]}
    />,
  );
  const [pair] = document.querySelectorAll("[data-pair]");
  const [old, next] = [...pair!.children];
  expect(old!.getAttribute("aria-hidden")).toBe("true");
  expect(old!.textContent).toContain("same");
  expect(next!.getAttribute("aria-hidden")).toBeNull();
  expect(old!.className).not.toContain("select-none");
});
