import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { FileChange, Hunk } from "../diff/model";
import type { RequestRecord } from "../requests/model";
import { timelineItem } from "../sessions/server-items";
import { addedFile, lockfileLines } from "../sessions/sample-tools";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { T0 } from "../test/sessions";
import { agentItem, compactionItem, toolItem, userItem } from "../test/timeline";
import { errorLimit } from "./CompactionLine";
import { EditCards, FileActivity, type EditCall } from "./EditCards";
import { TimelineEntry } from "./Items";
import type { AgentSwitch, RequestItem, Thinking, TimelineItem, Tool } from "./model";
import { checkName, readerRows, turnNames, type FileCall } from "./reader";
import { ReaderControls, useReader } from "./ReaderControls";
import { RequestLine } from "./RequestLine";
import { pathInside, SessionFolderProvider } from "./session-folder";

function draw(item: TimelineItem) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

const article = () => screen.getByRole("article");

describe("tool lines", () => {
  const esc = "\u001b";
  const tools: Record<Exclude<Tool["kind"], "edit">, Tool> = {
    command: { kind: "command", command: "pnpm build", output: null, exitCode: null },
    read: { kind: "read", path: "src/tunnel.ts", lines: { first: 10, last: 40 } },
    search: {
      kind: "search",
      query: "keepalive",
      path: "packages/ssh",
      results: null,
      output: null,
    },
    fetch: { kind: "fetch", url: "https://example.com/health", output: null },
    other: { kind: "other", name: "update_plan", summary: "3 steps", input: null, output: null },
  };
  const verbs: Record<keyof typeof tools, readonly [string, string]> = {
    command: ["Running", "Ran"],
    read: ["Reading", "Read"],
    search: ["Searching", "Searched"],
    fetch: ["Fetching", "Fetched"],
    other: ["update_plan", "update_plan"],
  };
  const subjects: Record<keyof typeof tools, string> = {
    command: "pnpm build",
    read: "src/tunnel.ts lines 10–40",
    search: "keepalive in packages/ssh",
    fetch: "https://example.com/health",
    other: "3 steps",
  };
  const subject = () => article().querySelector("[data-subject]")!;
  const end = () => article().querySelector("[data-end]");
  const status = () => article().querySelector("[data-status]")!.getAttribute("data-status");

  test.each(Object.keys(tools) as Array<keyof typeof tools>)(
    "a %s line shows its verb and subject, and its duration once it ends",
    (kind) => {
      const { rerender } = draw(toolItem(1, tools[kind], "running"));
      expect(status()).toBe("running");
      expect(article().textContent).toContain(verbs[kind][0]);
      expect(subject().textContent).toBe(subjects[kind]);
      expect(end()?.textContent ?? "").toBe("");
      rerender(
        <TimelineEntry
          item={toolItem(1, tools[kind], "done", { rev: 2 })}
          header={false}
          now={T0}
        />,
      );
      expect(status()).toBe("done");
      expect(article().textContent).toContain(verbs[kind][1]);
      expect(subject().textContent).toBe(subjects[kind]);
      expect(end()!.textContent).toBe("0.4s");
    },
  );

  test("a failed line keeps its verb, and a declined or cancelled one says so instead", () => {
    for (const [kind, ended, verb, ending] of [
      ["search", "failed", "Searched", "0.4s"],
      ["search", "declined", "Declined", "0.4s"],
      ["search", "cancelled", "Cancelled", "0.4s"],
      ["other", "declined", "update_plan", "Declined0.4s"],
    ] as const) {
      const { unmount } = draw(toolItem(1, tools[kind], ended));
      expect(status()).toBe(ended);
      expect(article().textContent).toContain(verb);
      if (verb !== verbs[kind][1]) expect(article().textContent).not.toContain(verbs[kind][1]);
      expect(end()!.textContent).toBe(ending);
      unmount();
    }
  });

  test("a command shows an exit code other than 0 before its duration", () => {
    const { unmount } = draw(
      toolItem(1, { ...tools.command, exitCode: 2 } as Tool, "failed", { duration: 12_400 }),
    );
    expect(end()!.textContent).toBe("Exit 212s");
    unmount();
    draw(toolItem(1, { ...tools.command, exitCode: 0 } as Tool, "done", { duration: 125_000 }));
    expect(end()!.textContent).toBe("2m 05s");
  });

  test("a search says how many results it found", () => {
    for (const [results, words] of [
      [12, "12 results"],
      [1, "1 result"],
      [0, "No results"],
    ] as const) {
      const { unmount } = draw(toolItem(1, { ...tools.search, results } as Tool));
      expect(end()!.textContent).toBe(`${words}0.4s`);
      unmount();
    }
  });

  test("a read of a whole file and an other tool with no summary show no more than they have", () => {
    const { unmount } = draw(toolItem(1, { kind: "read", path: "a.ts", lines: null }));
    expect(subject().textContent).toBe("a.ts");
    unmount();
    draw(toolItem(1, { ...tools.other, summary: null } as Tool));
    expect(subject().textContent).toBe("");
    expect(article().textContent).toContain("update_plan");
  });

  test("a command on many lines shows its first, and its details show all of it", async () => {
    const command = "docker run \\\n  --rm whaleshark";
    draw(toolItem(1, { kind: "command", command, output: null, exitCode: 0 }));
    expect(subject().textContent).toBe("docker run \\");
    await userEvent.click(screen.getByRole("button"));
    expect(article().querySelector("[data-input]")!.textContent).toBe(command);
  });

  test("the accessible name holds the verb, the subject, the status and the right end", () => {
    const { unmount } = draw(toolItem(1, { ...tools.command, output: "ok" } as Tool, "running"));
    expect(screen.getByRole("button", { name: "Running pnpm build, running" })).toBeTruthy();
    unmount();
    for (const ended of ["done", "failed"] as const) {
      const { unmount: next } = draw(
        toolItem(1, { ...tools.search, results: 12, output: "a" } as Tool, ended),
      );
      expect(
        screen.getByRole("button", {
          name: `Searched keepalive in packages/ssh, ${ended}, 12 results, 0.4s`,
        }),
      ).toBeTruthy();
      next();
    }
    for (const [ended, word] of [
      ["declined", "Declined"],
      ["cancelled", "Cancelled"],
    ] as const) {
      const { unmount: next } = draw(
        toolItem(1, { ...tools.search, results: 12, output: "a" } as Tool, ended),
      );
      expect(
        screen.getByRole("button", { name: `${word} keepalive in packages/ssh, 12 results, 0.4s` }),
      ).toBeTruthy();
      next();
    }
    draw(toolItem(1, { ...tools.command, output: "x", exitCode: 2 } as Tool, "failed"));
    expect(
      screen.getByRole("button", { name: "Ran pnpm build, failed, Exit 2, 0.4s" }),
    ).toBeTruthy();
  });

  test("a line is named once: its article has no name of its own", () => {
    const { unmount } = draw(toolItem(1, { ...tools.command, output: "ok" } as Tool));
    expect(article().hasAttribute("aria-label")).toBe(false);
    expect(article().querySelector(".sr-only")).toBeNull();
    unmount();
    draw(toolItem(1, tools.read, "declined", { duration: null }));
    expect(article().hasAttribute("aria-label")).toBe(false);
    expect(article().querySelector(".sr-only")!.textContent).toBe(
      "Declined src/tunnel.ts lines 10–40",
    );
    expect(article().querySelector("[data-subject]")!.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  describe("details", () => {
    const withOutput = (output: string) =>
      toolItem(1, { kind: "command", command: "pnpm test", output, exitCode: 0 });

    test("a line with output opens and closes on click, Enter and Space, starting closed", async () => {
      const user = userEvent.setup();
      draw(withOutput("all passed"));
      const button = screen.getByRole("button", { name: "Ran pnpm test, done, 0.4s" });
      const details = document.getElementById(button.getAttribute("aria-controls")!)!;
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(details.hidden).toBe(true);
      await user.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(details.hidden).toBe(false);
      expect(details.querySelector("[data-input]")!.textContent).toBe("pnpm test");
      expect(details.querySelector("[data-output]")!.textContent).toBe("all passed");
      await user.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("false");
      button.focus();
      await user.keyboard("{Enter}");
      expect(button.getAttribute("aria-expanded")).toBe("true");
      await user.keyboard(" ");
      expect(button.getAttribute("aria-expanded")).toBe("false");
    });

    test("a line with nothing to show is not a button", () => {
      draw(toolItem(1, tools.search));
      expect(screen.queryByRole("button")).toBeNull();
      expect(article().querySelector('[aria-hidden="true"].contents')!.textContent).toBe(
        "Searchedkeepalive in packages/ssh0.4s",
      );
    });

    test("a search, a fetch or another tool shows its input, then its output", async () => {
      const user = userEvent.setup();
      const { unmount } = draw(
        toolItem(1, { kind: "other", name: "t", summary: null, input: '{"a":1}', output: "done" }),
      );
      await user.click(screen.getByRole("button"));
      expect(article().querySelector("[data-input]")!.textContent).toBe('{"a":1}');
      expect(article().querySelector("[data-output]")!.textContent).toBe("done");
      unmount();
      draw(toolItem(1, { kind: "fetch", url: "https://x.test", output: "ok" }));
      await user.click(screen.getByRole("button"));
      expect(article().querySelector("[data-input]")!.textContent).toBe("https://x.test");
    });

    test("an output longer than 2,000 lines shows its last 2,000, below a note", async () => {
      const output = Array.from({ length: 2300 }, (_, index) => `line ${index + 1}`).join("\n");
      draw(withOutput(output));
      await userEvent.click(screen.getByRole("button"));
      const shown = article().querySelector("[data-output]")!.textContent!.split("\n");
      expect(shown).toHaveLength(2000);
      expect(shown[0]).toBe("line 301");
      expect(shown.at(-1)).toBe("line 2300");
      expect(screen.getByText("Earlier output not shown")).toBeTruthy();
    });

    test("terminal colour codes are removed from the output", async () => {
      draw(withOutput(`${esc}[32m✓${esc}[39m 14 passed\r\n${esc}[2mdone${esc}[22m`));
      await userEvent.click(screen.getByRole("button"));
      expect(article().querySelector("[data-output]")!.textContent).toBe("✓ 14 passed\ndone");
      expect(screen.queryByText("Earlier output not shown")).toBeNull();
    });

    test("the box of a running command follows its end until the user scrolls it up", async () => {
      const running = (output: string, rev: number) =>
        toolItem(1, { kind: "command", command: "pnpm test", output, exitCode: null }, "running", {
          rev,
        });
      const lines = (count: number) => Array.from({ length: count }, (_, i) => `l${i}`).join("\n");
      const { rerender } = draw(running(lines(5), 1));
      await userEvent.click(screen.getByRole("button"));
      const box = screen.getByRole("region", { name: "Details" });
      let height = 1000;
      let top = 0;
      Object.defineProperties(box, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, get: () => 320 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.max(0, Math.min(value, height - 320));
          },
        },
      });
      const update = (count: number, rev: number) =>
        rerender(<TimelineEntry item={running(lines(count), rev)} header={false} now={T0} />);
      height = 1200;
      update(6, 2);
      expect(top).toBe(880);
      fireEvent.wheel(box, { deltaY: -100 });
      top = 500;
      fireEvent.scroll(box);
      height = 1400;
      update(7, 3);
      expect(top).toBe(500);
      fireEvent.wheel(box, { deltaY: 100 });
      top = 1080;
      fireEvent.scroll(box);
      height = 1600;
      update(8, 4);
      expect(top).toBe(1280);
    });

    test("scrolling inside the box is kept from the timeline, until the box is at its end", () => {
      const outer = { wheel: 0 };
      const { container } = render(
        <div onWheel={() => outer.wheel++}>
          <TimelineEntry
            item={toolItem(1, { kind: "command", command: "x", output: "a", exitCode: 0 })}
            header={false}
            now={T0}
          />
        </div>,
      );
      act(() => screen.getByRole("button").click());
      const box = within(container).getByRole("region", { name: "Details" });
      let top = 100;
      Object.defineProperties(box, {
        scrollHeight: { configurable: true, get: () => 1000 },
        clientHeight: { configurable: true, get: () => 320 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = value;
          },
        },
      });
      fireEvent.wheel(box, { deltaY: -100 });
      expect(outer.wheel).toBe(0);
      top = 0;
      fireEvent.wheel(box, { deltaY: -100 });
      expect(outer.wheel).toBe(1);
    });
  });
});

describe("a compaction line", () => {
  const words = () => article().querySelector("[data-words]")!.textContent;
  const tokens = () => article().querySelector("[data-tokens]")?.textContent ?? null;

  test("says what happened, with the tokens when both are known, and is not a button", () => {
    for (const [fields, said, change] of [
      [{ status: "running" }, "Compacting the conversation", null],
      [{ status: "done" }, "Compacted the conversation", "84,000 → 12,000 tokens"],
      [{ status: "done", tokensBefore: null }, "Compacted the conversation", null],
      [{ status: "done", tokensAfter: null }, "Compacted the conversation", null],
      [{ status: "cancelled" }, "Compaction cancelled", null],
      [
        { status: "done", automatic: true },
        "Compacted the conversation automatically",
        "84,000 → 12,000 tokens",
      ],
      [{ status: "running", automatic: true }, "Compacting the conversation automatically", null],
      [{ status: "cancelled", automatic: true }, "Compaction cancelled automatically", null],
    ] as Array<[Parameters<typeof compactionItem>[1], string, string | null]>) {
      const { unmount } = draw(compactionItem(1, fields));
      expect(words()).toBe(said);
      expect(tokens()).toBe(change);
      if (change) expect(article().textContent).toContain(`${said}, ${change}`);
      expect(screen.queryByRole("button")).toBeNull();
      unmount();
    }
  });

  test("is a disclosure button when failed, which opens to its error", async () => {
    const user = userEvent.setup();
    draw(compactionItem(1, { status: "failed", error: "The agent ran out of room." }));
    const button = screen.getByRole("button", { name: "Compaction failed" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("The agent ran out of room.")).toBeTruthy();
    expect(document.getElementById(button.getAttribute("aria-controls")!)!.hidden).toBe(false);
    await user.click(button);
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
  });

  test("draws the error as text with hidden characters made visible, cut to a limit", async () => {
    const user = userEvent.setup();
    draw(compactionItem(1, { status: "failed", error: `bad‮text ${"e".repeat(errorLimit)}` }));
    const button = screen.getByRole("button", { name: "Compaction failed" });
    await user.click(button);
    const error = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(error.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(error.textContent!.endsWith("…")).toBe(true);
    expect(error.textContent!.length).toBeLessThan(errorLimit + 20);
  });
});

describe("edit cards", () => {
  const lines = (added: number, removed: number): Hunk => ({
    oldStart: 1,
    newStart: 1,
    lines: [
      ...Array.from({ length: removed }, (_, i) => ({
        kind: "removed" as const,
        text: `old ${i}`,
      })),
      ...Array.from({ length: added }, (_, i) => ({ kind: "added" as const, text: `new ${i}` })),
    ],
  });
  const changes: FileChange[] = [
    {
      change: "modified",
      path: "packages/ssh/src/tunnel.ts",
      binary: false,
      hunks: [lines(48, 12)],
    },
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
  const cards = (list = changes) =>
    render(
      <EditCards edits={[toolItem(1, { kind: "edit", changes: list }, "done") as EditCall]} />,
    );
  const paths = () => [...article().querySelectorAll("bdi")].map((path) => path.textContent);
  const file = (name: RegExp) => screen.getByRole("button", { name });
  const shownLines = () => article().querySelectorAll("[data-line]").length;

  test("one row per changed file, in order, with what happened to it, after the total", async () => {
    cards();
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
    expect(file(/^src\/retry/).title).toBe("src/retry.ts → src/backoff.ts");
    await userEvent.click(screen.getByRole("button", { name: "Show fewer files" }));
    expect(paths()).toHaveLength(4);
  });

  test("diffs start closed, and each row opens and closes its own", async () => {
    cards();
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
    cards(changes.slice(4));
    expect(screen.queryByText("Binary file")).toBeNull();
    const binary = file(/^fixtures/);
    expect(binary.textContent).not.toContain("+");
    await userEvent.click(binary);
    expect(screen.getByText("Binary file")).toBeTruthy();
    expect(paths()[0]).toBe("docs/a.md → docs/b.md");
    expect(screen.queryByRole("button", { name: /^docs/ })).toBeNull();
  });

  test("the line of an edit names its file and its status, and opens to its card", async () => {
    for (const [status, word] of [
      ["running", "running"],
      ["done", null],
      ["failed", "failed"],
      ["declined", "declined"],
      ["cancelled", "cancelled"],
    ] as const) {
      const { unmount } = render(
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
      expect(article().textContent).toContain("packages/ssh/src/tunnel.ts+48−12");
      unmount();
    }
  });

  test("an activity that edits one file twice offers Show in Changes once for it", () => {
    const edit = (id: number) =>
      toolItem(id, { kind: "edit", changes: [changes[0]!] }, "done") as FileCall;
    render(<FileActivity calls={[edit(1), edit(2)]} full />);
    expect(
      screen.getAllByRole("button", { name: "Show packages/ssh/src/tunnel.ts in Changes" }),
    ).toHaveLength(1);
  });

  test("a changed file inside the session's folder shows its path from there, and its full path on hover", () => {
    const list: FileChange[] = [
      {
        change: "modified",
        path: "/work/notes/src/notes.js",
        binary: false,
        hunks: [lines(1, 0)],
      },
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

  test("two edits of the same files show one row per file, with four visible", () => {
    const edit = toolItem(3, {
      kind: "edit",
      changes: Array.from({ length: 5 }, (_, i) => ({
        path: "src/" + i + ".ts",
        change: "modified",
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "new line" }] }],
      })),
    }) as EditCall;
    render(<EditCards edits={[edit, edit]} />);
    expect(screen.getByText("5 files changed")).toBeTruthy();
    expect(screen.getByText("+10")).toBeTruthy();
    expect(screen.queryByText("src/4.ts")).toBeNull();
    fireEvent.click(screen.getByText("Show 1 more file"));
    expect(screen.queryByText("new line")).toBeNull();
    fireEvent.click(screen.getByText("src/4.ts"));
    expect(screen.getByText("Edit 2 of 2")).toBeTruthy();
  });
});

describe("the reader", () => {
  const edit = toolItem(3, {
    kind: "edit",
    changes: [
      {
        path: "src/a.ts",
        change: "modified",
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "new line" }] }],
      },
    ],
  }) as EditCall;
  const read = toolItem(2, { kind: "read", path: "a.ts", lines: null });

  test("groups reads, gathers completed edits after the answer, and hides work in Minimal", () => {
    const items = [userItem(1), read, { ...read, id: "other" }, edit, agentItem(4)];
    expect(readerRows(items, "Balanced", true).map((r) => r.kind)).toEqual([
      "entry",
      "files",
      "files",
      "entry",
    ]);
    expect(readerRows(items, "Balanced", false).at(-1)).toMatchObject({
      kind: "changes",
      edits: [edit],
    });
    expect(readerRows(items, "Minimal", false).map((r) => r.kind)).toEqual(["entry", "entry"]);
    expect(readerRows([{ ...edit, status: "failed" }], "Full", false)).toHaveLength(1);
  });

  test("a divider marks only a change of turn settings, named from the agent's model list", () => {
    const turn = { model: "opus", effort: "low" };
    const names = turnNames({
      status: "listed",
      models: [
        {
          id: "haiku",
          name: "Haiku 5.5",
          description: null,
          isDefault: false,
          defaultLevel: "medium",
          levels: [
            { id: "low", name: "Low" },
            { id: "medium", name: "Medium" },
          ],
        },
      ],
    });
    const rows = readerRows(
      [
        userItem(1, "a", { turn }),
        userItem(2, "b", { turn }),
        userItem(3, "c", { turn: { model: "haiku", effort: null } }),
        userItem(4, "d", { turn: { model: "unlisted", effort: "max" } }),
      ],
      "Balanced",
      false,
      names,
    );
    expect(rows.map((r) => r.kind === "entry" && r.divider)).toEqual([
      undefined,
      undefined,
      "Haiku 5.5 · Medium",
      "unlisted · Max",
    ]);
  });

  test("copy keeps the original message text outside a session", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      render(<TimelineEntry item={agentItem(1, "**Hello**")} now={T0} />);
      expect(screen.queryByText("Claude Code")).toBeNull();
      fireEvent.click(screen.getByRole("button"));
      await screen.findByRole("button", { name: "Copied" });
      expect(writeText).toHaveBeenCalledWith("**Hello**");
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  test("the display preference persists for its session", async () => {
    function Controls() {
      return <ReaderControls {...useReader("reader-spec")} />;
    }
    const view = render(<Controls />);
    fireEvent.click(screen.getByRole("button", { name: "Conversation display" }));
    fireEvent.click(await screen.findByRole("button", { name: "Full" }));
    view.unmount();
    render(<Controls />);
    fireEvent.click(screen.getByRole("button", { name: "Conversation display" }));
    expect((await screen.findByRole("button", { name: "Full" })).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test("recognizes only direct checks and shows their exit result", () => {
    expect(checkName("pnpm exec vp test")).toBe("Test");
    expect(checkName("pnpm lint")).toBe("Lint");
    expect(checkName("test -f example")).toBeUndefined();
    expect(checkName("pnpm test || true")).toBeUndefined();
    render(
      <TimelineEntry
        item={toolItem(1, {
          kind: "command",
          command: "pnpm test",
          exitCode: 0,
          output: "success",
        })}
        now={T0}
      />,
    );
    expect(screen.getByText("Passed")).toBeTruthy();
  });
});

describe("a request line", () => {
  const details = <T extends { id: string }>({ id: _id, ...rest }: T) => rest;
  const approval = details(approvalRequest());
  const question = details(questionRequest());
  function line(record: RequestRecord) {
    const item: RequestItem = {
      id: "r1",
      seq: 1,
      rev: 1,
      time: T0,
      kind: "request",
      request: "r1",
      ...record,
    };
    const result = render(<RequestLine item={item} />);
    const found = result.container.querySelector("article")!;
    return { ...result, article: found, mark: found.querySelector("[data-mark]")! };
  }

  test("an open request shows its title and Waiting for you, and is not a button", () => {
    const { article: open, mark } = line({ details: approval, outcome: "open" });
    expect(mark.getAttribute("data-mark")).toBe("open");
    expect(within(open).getAllByText("Run a command")).toBeTruthy();
    expect(within(open).getByText("Waiting for you")).toBeTruthy();
    expect(open.querySelector("button")).toBeNull();
  });

  test("an ended request shows its mark and how it ended", () => {
    for (const [record, mark, end] of [
      [
        {
          details: approval,
          outcome: "answered",
          choice: { label: "Approve for session", allows: true },
        },
        "answered",
        "Approve for session",
      ],
      [
        { details: approval, outcome: "answered", choice: { label: "Deny", allows: false } },
        "refused",
        "Deny",
      ],
      [{ details: details(secretRequest()), outcome: "answered" }, "answered", "Provided"],
      [
        { details: details(trustRequest()), outcome: "answered", trusted: true },
        "answered",
        "Trusted",
      ],
      [
        { details: details(trustRequest()), outcome: "answered", trusted: false },
        "answered",
        "Not trusted",
      ],
      [{ details: details(secretRequest()), outcome: "declined" }, "refused", "Declined"],
      [{ details: approval, outcome: "cancelled" }, "refused", "Cancelled"],
      [{ details: question, outcome: "dismissed" }, "refused", "Dismissed"],
      [{ details: question, outcome: "answered", answers: [] }, "answered", "Answered"],
    ] as Array<[RequestRecord, string, string]>) {
      const result = line(record);
      expect(result.mark.getAttribute("data-mark")).toBe(mark);
      expect(result.article.querySelector("[data-end]")?.textContent).toBe(end);
      result.unmount();
    }
  });

  test("an answered question opens to show each question and its answer", async () => {
    const user = userEvent.setup();
    line({
      details: question,
      outcome: "answered",
      answers: [
        { chosen: ["Loop"], written: null },
        { chosen: ["Tests", "Lint"], written: "and types" },
      ],
    });
    const button = screen.getByRole("button", { name: "The agent has questions, Answered" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const shown = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect([...shown.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
      "Which part first?",
      "Which checks?",
    ]);
    expect([...shown.querySelectorAll("dd")].map((answer) => answer.textContent)).toEqual([
      "Loop",
      "Tests, Lint, and types",
    ]);
  });

  test("a dismissed question opens too; the other request lines do not", async () => {
    const user = userEvent.setup();
    const { unmount } = line({ details: question, outcome: "dismissed" });
    await user.click(screen.getByRole("button", { name: "The agent has questions, Dismissed" }));
    expect(screen.getAllByText("No answer")).toHaveLength(2);
    unmount();
    for (const record of [
      { details: question, outcome: "open" },
      { details: question, outcome: "cancelled" },
      { details: approval, outcome: "answered", choice: { label: "Deny", allows: false } },
    ] as RequestRecord[]) {
      const { article: other, unmount: done } = line(record);
      expect(other.querySelector("button")).toBeNull();
      done();
    }
  });
});

describe("thinking", () => {
  function thinking(fields: Partial<Thinking> = {}): Thinking {
    return {
      id: "t1",
      kind: "thinking",
      seq: 1,
      rev: 1,
      time: T0,
      text: "First I read **the loop**",
      streaming: false,
      ...fields,
    };
  }

  test('says "Thinking" while it streams, opens to its Markdown as it grows, and says "Reasoning summary" after', async () => {
    const user = userEvent.setup();
    const { rerender } = draw(thinking({ streaming: true }));
    const button = screen.getByRole("button", { name: "Thinking" });
    expect(button.textContent).toBe("Thinking");
    expect(button.querySelector('[data-status="running"]')).not.toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-thinking]")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-thinking] strong")?.textContent).toBe("the loop");
    rerender(
      <TimelineEntry
        item={thinking({
          rev: 2,
          streaming: true,
          text: "First I read **the loop**, then the tests",
        })}
        header={false}
        now={T0}
      />,
    );
    expect(document.querySelector("[data-thinking]")!.textContent).toContain("then the tests");
    await user.click(screen.getByRole("button", { name: "Thinking" }));
    expect(document.querySelector("[data-thinking]")).toBeNull();
    rerender(<TimelineEntry item={thinking({ rev: 3 })} header={false} now={T0} />);
    const done = screen.getByRole("button", { name: "Reasoning summary" });
    expect(done.textContent).toBe("Reasoning summary");
    expect(done.querySelector('[data-status="running"]')).toBeNull();
  });

  test("finished thinking with no text is not a button, and says only that the agent thought", () => {
    draw(thinking({ text: "" }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(article().querySelector(".sr-only")!.textContent).toBe("Thought");
    expect(article().textContent).not.toContain("summary");
  });
});

describe("items from the server", () => {
  const items = itemExamples.map((item) => timelineItem(timelineItemSchema.parse(item)));
  const newer = "This item needs a newer version of the app.";

  test("an item this app cannot show holds its place with one line that says it needs a newer app", () => {
    draw({ id: "x1", kind: "unknown", seq: 4, rev: 4, time: T0 });
    expect(document.querySelector('[data-seq="4"]')!.textContent).toBe(newer);
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("a request item shows as a request line, and a declined tool as declined", () => {
    const { unmount } = draw(
      items.find((item) => item.kind === "request" && item.outcome === "open")!,
    );
    expect(screen.queryByText(newer)).toBeNull();
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    unmount();
    draw(items.find((item) => item.kind === "tool" && item.status === "declined")!);
    expect(screen.queryByText(newer)).toBeNull();
    expect(document.querySelector('[data-status="declined"]')).not.toBeNull();
  });

  test("a notice draws Markdown without an author", () => {
    draw(items.find((item) => item.kind === "notice")!);
    const note = screen.getByRole("note", { name: "Session notice" });
    expect(note.querySelector("strong")?.textContent).toBe("2 warnings");
    expect(screen.queryByRole("article")).toBeNull();
  });

  test("a full notice reveals hidden characters in prose, links and code", () => {
    const prefix = "Here\u202e [link\u200b](https://example.org) `x\u2060`\n\n```\n\ufeff";
    const text = prefix.padEnd(3996, "x") + "\n```";
    draw({ kind: "notice", id: "n", seq: 1, rev: 1, time: T0, text });
    const note = screen.getByRole("note", { name: "Session notice" });
    expect(note.querySelectorAll("[data-hidden-character]")).toHaveLength(4);
    expect(within(note).getByRole("link").getAttribute("rel")).toBe("noopener noreferrer");
    expect(note.querySelector("pre")?.textContent).toBe(text.slice(prefix.length - 1, -4));
  });

  test('output whose start the server dropped begins with "Earlier output not shown", once', async () => {
    const user = userEvent.setup();
    const long = Array.from({ length: 2100 }, (_, index) => `line ${index}`).join("\n");
    for (const output of ["the end", long]) {
      const { unmount } = draw(
        toolItem(1, {
          kind: "command",
          command: "make",
          output,
          outputTruncated: true,
          exitCode: 0,
        }),
      );
      await user.click(screen.getByRole("button"));
      const shown = screen.getByRole("region", { name: "Details" });
      expect(within(shown).getAllByText("Earlier output not shown")).toHaveLength(1);
      unmount();
    }
  });

  test("a diff's closing note counts the lines the server dropped with those it does not show", async () => {
    const user = userEvent.setup();
    const short = { ...addedFile("a.txt", ["one", "two"]), linesOmitted: 1240 };
    const long = { ...addedFile("pnpm-lock.yaml", lockfileLines(2100)), linesOmitted: 1240 };
    render(
      <EditCards edits={[toolItem(1, { kind: "edit", changes: [short, long] }) as EditCall]} />,
    );
    expect(screen.getByText("Partial")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^a.txt/ }));
    expect(screen.getByText("1,240 lines not shown")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^pnpm-lock/ }));
    await user.click(screen.getByRole("button", { name: "Show 1,980 more lines" }));
    expect(screen.getByText("1,340 lines not shown")).toBeTruthy();
  });

  test("an edit with dropped changes says so on its line and its card", async () => {
    const note = "3 more changes not shown";
    const edit = toolItem(1, {
      kind: "edit",
      changes: [addedFile("a.txt", ["one"])],
      changesOmitted: 3,
    }) as EditCall;
    const { unmount } = render(<EditCards edits={[edit]} />);
    expect(article().lastElementChild!.textContent).toBe(note);
    unmount();
    draw(edit);
    await userEvent.click(screen.getByRole("button"));
    expect(screen.getByText(note)).toBeTruthy();
  });
});

describe("an agent switch line", () => {
  const item: AgentSwitch = {
    id: "x",
    seq: 1,
    rev: 1,
    time: 1,
    kind: "agent-switch",
    from: { id: "before", name: "First" },
    to: { id: "after", name: "Second" },
    handover: "  **hello**\r\n<a>🐋</a>\n\u200b ",
    leftOut: 0,
  };

  test("two switches keep their own names and records, including exact markup, and return focus to the line", async () => {
    const user = userEvent.setup();
    const copy = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(Error())
      .mockResolvedValue(undefined);
    const next = {
      ...item,
      id: "y",
      seq: 2,
      rev: 2,
      from: { ...item.to, name: "Renamed" },
      to: item.from,
      leftOut: 3,
      handover: "🐋".repeat(60000),
    };
    render(
      <>
        {[item, next].map((row) => (
          <TimelineEntry key={row.id} now={3} header={false} item={row} />
        ))}
      </>,
    );
    const line = screen.getByRole("button", { name: "Show handover for Second" });
    const other = screen.getByRole("button", { name: "Show handover for First" });
    expect(line.textContent).toBe("Switched from First to Second");
    expect(other.textContent).toBe(
      "Switched from Renamed to First, 3 earlier entries left out of the handover",
    );
    await user.click(line);
    const dialog = await screen.findByRole("dialog", { name: "Handover for Second" });
    const content = within(dialog).getByRole("region", { name: "Handover text" });
    expect(content.querySelector("strong,a")).toBeNull();
    expect(copy).not.toHaveBeenCalled();
    const button = within(dialog).getByRole("button", { name: "Copy" });
    await user.click(button);
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    expect(content.textContent).toBe(item.handover);
    await user.click(button);
    expect(copy).toHaveBeenLastCalledWith(item.handover);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(line));
    await user.click(other);
    const record = (await screen.findByRole("region", { name: "Handover text" })).querySelector(
      "pre",
    )!;
    expect(record.childNodes).toHaveLength(1);
    expect(record.firstChild?.nodeValue).toBe(next.handover);
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(copy).toHaveBeenLastCalledWith(next.handover);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(other));
  });

  test("distinguishes stored names that match after clipping", () => {
    const name = "x".repeat(80);
    const row = {
      ...item,
      from: { id: "one", name: name + "1" },
      to: { id: "two", name: name + "2" },
    };
    render(<TimelineEntry item={row} now={3} header={false} />);
    expect(
      screen.getByRole("button", { name: "Show handover for " + name + "… (two)" }).textContent,
    ).toBe("Switched from " + name + "… (one) to " + name + "… (two)");
  });
});
