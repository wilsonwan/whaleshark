import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import type { FileChange, Hunk } from "../diff/model";
import { T0 } from "../test/sessions";
import { toolItem } from "../test/timeline";
import { EditCards, FileActivity, type EditCall } from "./EditCards";
import type { FileCall } from "./reader";
import { TimelineEntry } from "./Items";
import { pathInside, SessionFolderProvider } from "./session-folder";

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

function draw(list = changes) {
  return render(
    <EditCards edits={[toolItem(1, { kind: "edit", changes: list }, "done") as EditCall]} />,
  );
}

const paths = () =>
  [...screen.getByRole("article").querySelectorAll("bdi")].map((path) => path.textContent);
const file = (name: RegExp) => screen.getByRole("button", { name });
const shownLines = () => screen.getByRole("article").querySelectorAll("[data-line]").length;

describe("edit cards", () => {
  test("one row per changed file, in order, with what happened to it, after the total", async () => {
    draw();
    expect(screen.getAllByRole("button")[0]!.textContent).toBe("6 files changed+50−19");
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more files" }));
    expect(paths()).toEqual([
      "packages/ssh/src/tunnel.ts",
      "test/reconnect.test.ts",
      "src/fixed-retry.ts",
      "src/retry.ts → src/backoff.ts",
      "docs/a.md → docs/b.md",
      "fixtures/drop.pcap",
    ]);
    expect(file(/^test\/reconnect/).textContent).toContain("New");
    expect(file(/^fixtures/).textContent).toContain("New");
    expect(file(/^src\/fixed-retry/).textContent).toContain("Deleted");
    expect(file(/^packages/).textContent).toBe("packages/ssh/src/tunnel.ts+48−12");
    await userEvent.click(screen.getByRole("button", { name: "Show fewer files" }));
    expect(paths()).toHaveLength(4);
  });

  test("a row shows its counts, its path is cut from the start, and its tooltip holds all of it", () => {
    draw();
    const row = file(/^src\/retry/);
    expect(row.title).toBe("src/retry.ts → src/backoff.ts");
    expect(row.querySelector(".text-diff-add-fg")!.textContent).toBe("+1");
    expect(row.querySelector(".text-diff-del-fg")!.textContent).toBe("−1");
    const path = row.querySelector("bdi")!.parentElement!;
    expect(path.getAttribute("dir")).toBe("rtl");
    expect(path.className).toContain("truncate");
    expect(path.className).toContain("font-code");
  });

  test("diffs start closed, and each row opens and closes its own", async () => {
    draw();
    expect(shownLines()).toBe(0);
    const deleted = file(/^src\/fixed-retry/);
    const modified = file(/^packages/);
    for (const row of [deleted, modified]) expect(row.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(deleted);
    expect(deleted.getAttribute("aria-expanded")).toBe("true");
    expect(shownLines()).toBe(6);
    await userEvent.click(modified);
    expect(shownLines()).toBe(26);
    await userEvent.click(deleted);
    expect(deleted.getAttribute("aria-expanded")).toBe("false");
    expect(shownLines()).toBe(20);
  });

  test('a binary change shows "Binary file", and a rename with no hunks cannot open', async () => {
    draw(changes.slice(4));
    expect(screen.queryByText("Binary file")).toBeNull();
    const binary = file(/^fixtures/);
    expect(binary.textContent).not.toContain("+");
    await userEvent.click(binary);
    expect(screen.getByText("Binary file").className).toContain("text-muted");
    expect(paths()[0]).toBe("docs/a.md → docs/b.md");
    expect(screen.queryByRole("button", { name: /^docs/ })).toBeNull();
  });
});

describe("the line of an edit", () => {
  test.each([
    ["running", "running"],
    ["done", null],
    ["failed", "failed"],
    ["declined", "declined"],
    ["cancelled", "cancelled"],
  ] as const)("when %s, names its file and says so", async (status, word) => {
    render(
      <TimelineEntry
        item={toolItem(1, { kind: "edit", changes: [changes[0]!] }, status)}
        now={T0}
      />,
    );
    const line = screen.getByRole("button", { name: /^Edit/ });
    expect(line.textContent).toBe("Edittunnel.ts" + (word ?? ""));
    expect(line.querySelector("[data-status]")?.getAttribute("data-status")).toBe(
      word ? status : undefined,
    );
    expect(line.getAttribute("aria-expanded")).toBe(String(status === "failed"));
    if (status !== "failed") await userEvent.click(line);
    expect(screen.getByRole("article").textContent).toContain("packages/ssh/src/tunnel.ts+48−12");
  });

  test("an activity that edits one file twice offers Show in Changes once for it", () => {
    const edit = (id: number) =>
      toolItem(id, { kind: "edit", changes: [changes[0]!] }, "done") as FileCall;
    render(<FileActivity calls={[edit(1), edit(2)]} full />);
    expect(
      screen.getAllByRole("button", { name: "Show packages/ssh/src/tunnel.ts in Changes" }),
    ).toHaveLength(1);
  });
});

test("a changed file inside the session's folder shows its path from there, and its full path on hover", () => {
  const list: FileChange[] = [
    { change: "modified", path: "/work/notes/src/notes.js", binary: false, hunks: [lines(1, 0)] },
    {
      change: "renamed",
      oldPath: "/work/notes/a.md",
      path: "/work/notes/docs/a.md",
      binary: false,
      hunks: [lines(1, 1)],
    },
    { change: "modified", path: "/work/notes-old/x.js", binary: false, hunks: [lines(1, 0)] },
    { change: "modified", path: "/etc/hosts", binary: false, hunks: [lines(1, 0)] },
  ];
  render(
    <SessionFolderProvider value="/work/notes">
      <EditCards edits={[toolItem(1, { kind: "edit", changes: list }, "done") as EditCall]} />
    </SessionFolderProvider>,
  );
  expect(paths()).toEqual([
    "src/notes.js",
    "a.md → docs/a.md",
    "/work/notes-old/x.js",
    "/etc/hosts",
  ]);
  expect(file(/^src\/notes\.js/).getAttribute("title")).toBe("/work/notes/src/notes.js");
});

test("paths are cut at the session's folder only on a whole folder name", () => {
  expect(pathInside("/work/notes/src/a.ts", "/work/notes/")).toBe("src/a.ts");
  expect(pathInside("/work/notes2/a.ts", "/work/notes")).toBe("/work/notes2/a.ts");
  expect(pathInside("C:\\work\\notes\\a.ts", "C:\\work\\notes")).toBe("a.ts");
  expect(pathInside("relative/a.ts", null)).toBe("relative/a.ts");
});
