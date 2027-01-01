import { handledShortcut } from "../test/keys";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { highlight, Markdown } from "../markdown";
import { writeSavedSetting } from "../saved-settings";
import { initAppearance, presets, saveCustomTheme } from "../theme";
import { TooltipProvider } from "../ui/Tooltip";
import { DiffView } from "./DiffView";
import type { Hunk } from "./model";
import { restoreRealTimers } from "../test/timers";

beforeAll(async () => {
  await highlight("ts", "const ready = true;");
});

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

async function highlighted(root: ParentNode) {
  const lines = rows(root);
  await act(async () => {
    await highlight(
      "ts",
      lines
        .filter((row) => row.dataset.line !== "removed")
        .map(text)
        .join("\n"),
    );
    if (lines.some((row) => row.dataset.line === "removed"))
      await highlight(
        "ts",
        lines
          .filter((row) => row.dataset.line !== "added")
          .map(text)
          .join("\n"),
      );
  });
  expect(lines[0]!.parentElement!.hasAttribute("data-highlighted")).toBe(true);
}

const many = (count: number) => [
  hunk(
    1,
    1,
    Array.from({ length: count }, (_, index) => `+line ${index + 1}`),
  ),
];

describe("the diff view", () => {
  test.each([false, true])("fills the words that changed, side by side %s", async (split) => {
    const lines = ["-const limit = 100;", '+const limit = "none";'];
    const { container } = render(
      <DiffView path="a.ts" hunks={[hunk(1, 1, lines)]} split={split} />,
    );
    const changed = () =>
      [...container.querySelectorAll("[data-changed]")].map((part) => part.textContent);
    expect(changed()).toEqual(["100", '"none"']);
    if (!split) await highlighted(container);
    expect(changed()).toEqual(["100", '"none"']);
    expect(rows(container).map(text)).toEqual(lines.map((line) => line.slice(1)));
  });

  test("a match preserves syntax colours and changed words outside it", async () => {
    const hunks = [hunk(1, 1, ["-const limit = 100;", '+const limit = "none";'])];
    const match = { hunk: 0, row: 1, offset: 1, start: 6, end: 11 };
    const { container, rerender } = render(<DiffView path="a.ts" hunks={hunks} match={match} />);
    await highlighted(container);
    const added = rows(container)[1]!;
    expect(added.querySelector("mark")?.textContent).toBe("limit");
    expect(added.querySelector(".text-syn-kw")?.textContent).toBe("const");
    expect(added.querySelector("[data-changed]")?.textContent).toBe('"none"');
    rerender(<DiffView path="a.ts" hunks={hunks} match={{ ...match, start: 3, end: 16 }} />);
    expect(added.querySelector("mark")?.textContent).toBe('st limit = "n');
    expect(added.querySelector(".text-syn-kw")?.textContent).toBe("con");
    expect(added.querySelector("[data-changed]")?.textContent).toBe('one"');
    expect(text(added)).toBe('const limit = "none";');
  });

  test("shows each hunk under its header, numbering lines from their side, and says added or removed to a screen reader", () => {
    const { container } = render(<DiffView path="a.zorb" hunks={sample} />);
    expect(screen.getAllByText(/^@@/).map((header) => header.textContent)).toEqual([
      "@@ -84,3 +84,3 @@",
      "@@ -118,2 +126,2 @@",
    ]);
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
    const spoken = (row: HTMLElement) => row.querySelector(".sr-only")?.textContent ?? null;
    expect(spoken(context!)).toBeNull();
    expect(spoken(removed!)).toBe("removed ");
    expect(spoken(added!)).toBe("added ");
  });

  test("a hunk whose place is not known has no header or numbers, and an unknown language is plain text", async () => {
    const { container } = render(
      <DiffView path="a.zorb" hunks={[hunk(0, 0, [" same", "-old", '+const delay = "x";'])]} />,
    );
    await act(async () => {});
    expect(screen.queryByText(/^@@/)).toBeNull();
    expect(rows(container).map(gutter)).toEqual([" ", "−", "+"]);
    expect(container.querySelector("[data-highlighted]")).toBeNull();
    expect(container.querySelector("[class*='text-syn-']")).toBeNull();
    expect(text(rows(container)[2]!)).toBe('const delay = "x";');
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("a file in a known language is highlighted with the code block classes", async () => {
    const { container } = render(<DiffView path="src/tunnel.ts" hunks={sample} />);
    await highlighted(rows(container)[0]!.parentElement!);
    const [, , added] = rows(container);
    expect(added!.querySelector(".text-syn-kw")?.textContent).toBe("const");
    expect(added!.querySelector(".text-syn-str")?.textContent).toContain("x");
    expect(text(added!)).toBe('  const delay = "x";');
    expect(rows(container)[1]!.querySelector(".text-syn-kw")?.textContent).toBe("await");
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

  test("shows at most 2,000 lines, and says how many are not shown", async () => {
    const { container } = render(<DiffView path="a.zorb" hunks={many(3240)} />);
    await userEvent.click(screen.getByRole("button", { name: "Show 1,980 more lines" }));
    expect(rows(container)).toHaveLength(2000);
    expect(text(rows(container).at(-1)!)).toBe("line 2000");
    expect(screen.getByText("1,240 lines not shown")).toBeTruthy();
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
      restoreRealTimers();
      expect(container.querySelector("[data-highlighted]")).toBeNull();
      const second = observed[1]!;
      act(() =>
        second.callback(
          [{ isIntersecting: true, target: second.target } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        ),
      );
      await highlighted(second.target);
      const blocks = [...container.querySelectorAll("[data-line]")].map((row) => row.parentElement);
      const lit = new Set(blocks.filter((block) => block?.hasAttribute("data-highlighted")));
      expect(lit.size).toBe(1);
      expect([...lit][0]).toBe(second.target);
    } finally {
      restoreRealTimers();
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
    handledShortcut(button("new line 21"), "Enter", { ctrlKey: true, shiftKey: true });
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
    render(
      <DiffView
        path={path}
        hunks={[
          ...[-1, 0, 1.5, 2147483648, NaN, Infinity].map((bad) => hunk(bad, bad, [" bad"])),
          hunk(1, 1, ["-removed"]),
          hunk(2, 2, ["+added"]),
        ]}
        onSelectLine={vi.fn()}
      />,
    );
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Select old line 1",
      "Select new line 2",
    ]);
    cleanup();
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

test("side by side pairs removed lines with the added lines after them, and a screen reader hears an unchanged line once", () => {
  render(
    <DiffView
      path="a.ts"
      split
      hunks={[
        { oldStart: 1, newStart: 1, lines: [{ kind: "context", text: "same" }] },
        {
          oldStart: 4,
          newStart: 4,
          lines: [
            { kind: "removed", text: "gone" },
            { kind: "removed", text: "before" },
            { kind: "added", text: "after" },
          ],
        },
      ]}
    />,
  );
  const pairs = [...document.querySelectorAll("[data-pair]")];
  expect(pairs.map((pair) => [...pair.children].map((side) => side.textContent))).toEqual([
    ["1 same", "1 same"],
    ["4−removed gone", "4+added after"],
    ["5−removed before", ""],
  ]);
  const [old, next] = [...pairs[0]!.children];
  expect(old!.getAttribute("aria-hidden")).toBe("true");
  expect(next!.getAttribute("aria-hidden")).toBeNull();
  expect(old!.className).not.toContain("select-none");
});

test("a mounted message and diff follow a theme switch and back without retokenising", async () => {
  writeSavedSetting("theme", "light");
  writeSavedSetting("theme.light", "Paper");
  initAppearance();
  saveCustomTheme("kelp", {
    ...presets.light[1]!,
    name: "Kelp",
    syntax: { keyword: "#023820", comment: "#341739", italicComments: true },
  });
  const line = "const level = 12; // depth";
  await highlight("ts", line);
  const { container } = render(
    <TooltipProvider>
      <Markdown text={["```ts", line, "```"].join("\n")} />
      <DiffView path="sound.ts" hunks={[hunk(1, 1, ["-const level = 10; // depth", "+" + line])]} />
    </TooltipProvider>,
  );
  await highlighted(container);
  const code = container.querySelector("pre[data-highlighted]")!;
  const added = rows(container)[1]!;
  const spans = () =>
    [code, added].flatMap((node) => [
      node.querySelector(".text-syn-kw"),
      node.querySelector(".text-syn-comment"),
    ]);
  const mounted = spans();
  for (const span of mounted) expect(span).toBeTruthy();
  const value = (name: string) => document.documentElement.style.getPropertyValue(name);
  const palette = () => ["--syn-kw", "--syn-comment", "--comment-light"].map(value);
  const before = palette();
  act(() => writeSavedSetting("theme.light", "kelp"));
  expect(palette()).toEqual([
    "light-dark(#023820, #c4b5fd)",
    "light-dark(#341739, #97a1b1)",
    "italic",
  ]);
  expect(added.querySelector("[data-changed]")?.textContent).toBe("12");
  expect(added.querySelector("[data-changed]")?.classList.contains("bg-diff-add-word")).toBe(true);
  act(() => writeSavedSetting("theme.light", "Paper"));
  expect(palette()).toEqual(before);
  spans().forEach((span, i) => {
    expect(span).toBe(mounted[i]);
    expect(span?.isConnected).toBe(true);
  });
});
