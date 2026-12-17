import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { FileChange, Hunk } from "../diff/model";
import type { RequestRecord } from "../requests/model";
import { timelineItem } from "../sessions/server-items";
import { addedFile } from "../sessions/sample-tools";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { session, T0 } from "../test/sessions";
import { agentItem, compactionItem, toolItem, userItem } from "../test/timeline";
import { errorLimit } from "./CompactionLine";
import { EditCards, FileActivity, type EditCall } from "./EditCards";
import { TimelineEntry } from "./Items";
import type { AgentSwitch, RequestItem, SubagentItem, Thinking, TimelineItem, Tool } from "./model";
import { checkName, readerRows, turnNames, type FileCall } from "./reader";
import { ReaderControls, useReader } from "./ReaderControls";
import { RequestLine } from "./RequestLine";
import { pathInside, SessionFolderProvider } from "./session-folder";
import { createMachinesStore } from "../machines/store";
import { listAgents, useListAgentsWhenShown } from "../new-session/agents";
import { SourceProvider, useSource, useSourceState, type TimelineListener } from "../sessions/data";
import { mergedSource } from "../sessions/merged-source";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { agentWith, createAgentSource, deferred, type AgentSource } from "../test/agents";
import { fakeMachines, localSummary } from "../test/machines";
import { agent, connectedState, fakeServer, machine, result, sessionEntity } from "../test/server";
import { Timeline } from "./Timeline";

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

  test("each kind of line shows its verb and subject, and its duration once it ends", () => {
    for (const kind of Object.keys(tools) as Array<keyof typeof tools>) {
      const { rerender, unmount } = draw(toolItem(1, tools[kind], "running"));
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
      unmount();
    }
  });

  test("the subject and right end show only what the tool has, and a line with nothing to show is not a button", () => {
    const shows = (item: TimelineItem, subjectText: string | null, ending: string) => {
      const { unmount } = draw(item);
      if (subjectText !== null) expect(subject().textContent).toBe(subjectText);
      expect(end()!.textContent).toBe(ending);
      if (item.kind === "tool" && item.tool.kind === "search") {
        expect(screen.queryByRole("button")).toBeNull();
      }
      unmount();
    };
    shows(
      toolItem(1, { ...tools.command, exitCode: 2 } as Tool, "failed", { duration: 12_400 }),
      null,
      "Exit 212s",
    );
    shows(
      toolItem(1, { ...tools.command, exitCode: 0 } as Tool, "done", { duration: 125_000 }),
      null,
      "2m 05s",
    );
    for (const [results, words] of [
      [12, "12 results"],
      [1, "1 result"],
      [0, "No results"],
    ] as const) {
      shows(toolItem(1, { ...tools.search, results } as Tool), null, `${words}0.4s`);
    }
    shows(toolItem(1, { kind: "read", path: "a.ts", lines: null }), "a.ts", "0.4s");
    const { unmount } = draw(toolItem(1, { ...tools.other, summary: null } as Tool));
    expect(subject().textContent).toBe("");
    expect(article().textContent).toContain("update_plan");
    unmount();
    draw(toolItem(1, tools.other, "declined"));
    expect(article().textContent).toContain("update_plan");
    expect(end()!.textContent).toBe("Declined0.4s");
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
      expect(article().textContent).not.toContain("Searched");
      next();
    }
    draw(toolItem(1, { ...tools.command, output: "x", exitCode: 2 } as Tool, "failed"));
    expect(
      screen.getByRole("button", { name: "Ran pnpm build, failed, Exit 2, 0.4s" }),
    ).toBeTruthy();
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

    test("a search, a fetch or another tool shows its input, then its output, and a command all its lines", async () => {
      const user = userEvent.setup();
      const { unmount } = draw(
        toolItem(1, { kind: "other", name: "t", summary: null, input: '{"a":1}', output: "done" }),
      );
      await user.click(screen.getByRole("button"));
      expect(article().querySelector("[data-input]")!.textContent).toBe('{"a":1}');
      expect(article().querySelector("[data-output]")!.textContent).toBe("done");
      unmount();
      const second = draw(toolItem(1, { kind: "fetch", url: "https://x.test", output: "ok" }));
      await user.click(screen.getByRole("button"));
      expect(article().querySelector("[data-input]")!.textContent).toBe("https://x.test");
      second.unmount();
      const command = "docker run \\\n  --rm whaleshark";
      draw(toolItem(1, { kind: "command", command, output: null, exitCode: 0 }));
      expect(article().querySelector("[data-subject]")!.textContent).toBe("docker run \\");
      await user.click(screen.getByRole("button"));
      expect(article().querySelector("[data-input]")!.textContent).toBe(command);
    });

    test("an output longer than 2,000 lines shows its last 2,000 below a note, and colour codes are removed", async () => {
      const user = userEvent.setup();
      const output = Array.from({ length: 2300 }, (_, index) => `line ${index + 1}`).join("\n");
      const { unmount } = draw(withOutput(output));
      await user.click(screen.getByRole("button"));
      const shown = article().querySelector("[data-output]")!.textContent!.split("\n");
      expect(shown).toHaveLength(2000);
      expect(shown[0]).toBe("line 301");
      expect(shown.at(-1)).toBe("line 2300");
      expect(screen.getByText("Earlier output not shown")).toBeTruthy();
      unmount();
      draw(withOutput(`${esc}[32m✓${esc}[39m 14 passed\r\n${esc}[2mdone${esc}[22m`));
      await user.click(screen.getByRole("button"));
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

  test("is a disclosure button when failed, which opens to its error drawn as text with hidden characters made visible, cut to a limit", async () => {
    const user = userEvent.setup();
    const { unmount } = draw(
      compactionItem(1, { status: "failed", error: "The agent ran out of room." }),
    );
    const button = screen.getByRole("button", { name: "Compaction failed" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("The agent ran out of room.")).toBeTruthy();
    expect(document.getElementById(button.getAttribute("aria-controls")!)!.hidden).toBe(false);
    await user.click(button);
    expect(screen.queryByText("The agent ran out of room.")).toBeNull();
    unmount();
    draw(compactionItem(1, { status: "failed", error: `bad‮text ${"e".repeat(errorLimit)}` }));
    const long = screen.getByRole("button", { name: "Compaction failed" });
    await user.click(long);
    const error = document.getElementById(long.getAttribute("aria-controls")!)!;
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

  test('diffs start closed, each row opens and closes its own, a binary change shows "Binary file", and a rename with no hunks cannot open', async () => {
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
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more files" }));
    expect(screen.queryByText("Binary file")).toBeNull();
    const binary = file(/^fixtures/);
    expect(binary.textContent).not.toContain("+");
    await userEvent.click(binary);
    expect(screen.getByText("Binary file")).toBeTruthy();
    expect(paths()[4]).toBe("docs/a.md → docs/b.md");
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

  test("an open request shows its title and Waiting for you and is not a button, and an ended one its mark and how it ended", () => {
    const { article: open, mark, unmount } = line({ details: approval, outcome: "open" });
    expect(mark.getAttribute("data-mark")).toBe("open");
    expect(within(open).getAllByText("Run a command")).toBeTruthy();
    expect(within(open).getByText("Waiting for you")).toBeTruthy();
    expect(open.querySelector("button")).toBeNull();
    unmount();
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

  test("an answered or dismissed question opens to show each question and its answer; the other request lines do not", async () => {
    const user = userEvent.setup();
    const { unmount } = line({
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
    unmount();
    const dismissed = line({ details: question, outcome: "dismissed" });
    await user.click(screen.getByRole("button", { name: "The agent has questions, Dismissed" }));
    expect(screen.getAllByText("No answer")).toHaveLength(2);
    dismissed.unmount();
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

  test("an item this app cannot show says it needs a newer app, while a request item shows as a request line and a declined tool as declined", () => {
    const unknown = draw({ id: "x1", kind: "unknown", seq: 4, rev: 4, time: T0 });
    expect(document.querySelector('[data-seq="4"]')!.textContent).toBe(newer);
    expect(screen.queryByRole("button")).toBeNull();
    unknown.unmount();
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

  test("a diff's closing note counts the lines the server dropped", async () => {
    const user = userEvent.setup();
    const short = { ...addedFile("a.txt", ["one", "two"]), linesOmitted: 1240 };
    render(<EditCards edits={[toolItem(1, { kind: "edit", changes: [short] }) as EditCall]} />);
    expect(screen.getByText("Partial")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^a.txt/ }));
    expect(screen.getByText("1,240 lines not shown")).toBeTruthy();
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

describe("a subagent line", () => {
  const run: SubagentItem = {
    id: "opaque/id",
    kind: "subagent",
    seq: 1,
    rev: 1,
    time: T0,
    name: "Reviewer",
    description: "Read the changes",
    status: "running",
    progress: null,
    result: null,
    resultCut: false,
    duration: null,
    depth: null,
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "Date"],
      now: T0,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const frame = () => act(() => vi.advanceTimersToNextFrame());

  function sourceFor(items = [run], supported = true) {
    const agent = agentWith("other", { subagents: !supported, stopSubagent: supported });
    return createAgentSource({
      sessions: [session("s", { agent: agent.id }), session("t", { agent: agent.id })],
      agents: [agent],
      timelines: { s: items, t: [run] },
    });
  }

  function view(source: AgentSource, index = 0) {
    return (
      <SourceProvider source={source}>
        <Timeline session={source.getState()!.sessions[index]!} />
      </SourceProvider>
    );
  }

  async function show(source = sourceFor()) {
    const stop = vi.spyOn(source, "stopSubagent");
    const parent = vi.spyOn(source, "stop");
    const subscribe = source.subscribeTimeline;
    let listener: TimelineListener;
    source.subscribeTimeline = (id, next) => {
      listener = next;
      return subscribe(id, next);
    };
    const user = userEvent.setup();
    const result = render(view(source));
    await act(async () => listAgents(source));
    return {
      source,
      stop,
      parent,
      user,
      ...result,
      push: listener!.item,
    };
  }

  const stopButton = () => screen.getByRole("button", { name: "Stop Reviewer" });
  const disclosure = () => screen.getByRole("button", { name: /Reviewer .*running/ });

  test("the collapsed line reveals the supplied fields and opens a bounded report with safe links", async () => {
    const user = userEvent.setup();
    const max = Number.MAX_SAFE_INTEGER;
    const fill = (n: number) => "🐋".repeat(n - 1) + "\u202e";
    const report =
      "**Check** [safe](https://example.org) [bad](javascript:alert) [file](file:///tmp/report)\n\n";
    const item = timelineItem(
      timelineItemSchema.parse({
        ...run,
        status: "failed",
        name: fill(100),
        description: fill(1000),
        depth: 16,
        progress: { toolUses: max, tokens: max, lastTool: fill(200), summary: fill(400) },
        result: report + fill(16000 - report.length),
        resultCut: true,
        duration: max,
        error: "**" + fill(996) + "**",
      }),
    );
    render(<TimelineEntry item={item} header={false} now={T0} />);
    const line = screen.getByRole("button");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    for (const text of [
      fill(100),
      fill(1000),
      fill(200),
      fill(400),
      "failed",
      "Depth 16",
      "9,007,199,254,740,991 tools · 9,007,199,254,740,991 tokens",
    ])
      expect(line.textContent).toContain(text);
    expect(line.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(4);
    expect(screen.queryByText("Check")).toBeNull();
    await user.click(line);
    const details = document.getElementById(line.getAttribute("aria-controls")!)!;
    expect(details.textContent).toContain(fill(16000 - report.length));
    expect(details.textContent).toContain("**" + fill(996) + "**");
    expect(details.textContent).toContain("Duration 150119987579m 00s");
    expect(details.querySelectorAll("strong")).toHaveLength(1);
    expect(details.querySelector("strong")?.textContent).toBe("Check");
    expect(details.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(2);
    expect(screen.getByText("Report cut short")).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "safe" }).getAttribute("rel")).toBe(
      "noopener noreferrer",
    );
    expect(screen.getAllByRole("article")).toHaveLength(1);
    await user.click(line);
    expect(screen.queryByText("Report cut short")).toBeNull();
  });

  test("zero, empty and absent fields survive expansion and a late result without adding a message", async () => {
    const initial = { ...run, name: null, description: "" };
    const { user, source, stop } = await show(sourceFor([initial]));
    const line = screen.getByRole("button", { name: "Subagent running" });
    expect(screen.getByRole("button", { name: "Stop Subagent" })).toBeTruthy();
    await user.click(line);
    const article = screen.getByRole("article");
    expect(article.textContent?.replaceAll(" ", "")).toBe("SubagentrunningStop");
    source.write("s", {
      ...initial,
      status: "done",
      depth: 1,
      duration: 0,
      progress: { tokens: 0, toolUses: 0, lastTool: null, summary: null },
    });
    await frame();
    expect(screen.getByText("Duration 0.0s")).toBeTruthy();
    expect(line.textContent).toContain("Depth 1 done 0 tools · 0 tokens");
    expect(article.querySelector("a")).toBeNull();
    source.write("s", {
      ...initial,
      status: "done",
      result: "**Read** the file",
      resultCut: false,
    });
    source.write("s", { id: "note", time: T0, kind: "notice", text: "3 subagents omitted" });
    await frame();
    expect(article.querySelector("strong")?.textContent).toBe("Read");
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("note").textContent).toBe("3 subagents omitted");
    expect(screen.getAllByRole("article")).toEqual([article]);
    expect(screen.queryByText("Report cut short")).toBeNull();
    expect(stop).not.toHaveBeenCalled();
  });

  test("Tab, Enter and Space reach separate buttons and a successful Stop stays busy until the ending revision", async () => {
    const { user, source, stop, parent } = await show();
    const response = deferred<Outcome<void>>();
    stop.mockReturnValue(response.promise);
    const line = disclosure();
    const button = stopButton();
    screen.getByRole("region", { name: "Conversation" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(line);
    await user.keyboard("{Enter}");
    expect(line.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard(" ");
    expect(line.getAttribute("aria-expanded")).toBe("false");
    await user.tab();
    expect(document.activeElement).toBe(button);
    await user.keyboard(" ");
    expect(button.textContent).toBe("Stopping…");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard("{Enter}");
    fireEvent.click(button);
    await act(async () => response.resolve(ok(undefined)));
    source.write("s", {
      ...run,
      progress: { tokens: 1240, toolUses: 3, lastTool: "Read", summary: "Reviewing" },
    });
    await frame();
    expect(line.textContent).toContain("3 tools · 1,240 tokens · Read · Reviewing");
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Stopping…");
    expect(stop.mock.calls).toEqual([["s", run.id]]);
    expect(parent).not.toHaveBeenCalled();
    source.write("s", { ...run, status: "stopped" });
    await frame();
    expect(document.activeElement).toBe(line);
    expect(screen.getByText("stopped")).toBeTruthy();
    expect(screen.queryByText("Stopping…")).toBeNull();
  });

  test("only a person retries a failed Stop, even on progress, and a sibling runs independently", async () => {
    const second = { ...run, id: "second", seq: 2, rev: 2 };
    const { user, source, stop } = await show(sourceFor([run, second]));
    const [one, two] = screen.getAllByRole("article");
    const button = within(one!).getByRole("button", { name: "Stop Reviewer" });
    stop.mockResolvedValueOnce(failed("Lost\u200b reply"));
    button.focus();
    await user.keyboard("{Enter}");
    expect(within(one!).getByRole("alert").querySelector("[data-hidden-character]")).toBeTruthy();
    expect(within(two!).queryByRole("alert")).toBeNull();
    source.write("s", { ...run, description: "More" });
    await frame();
    expect(screen.getByRole("alert").textContent).toBe("Lost\u200b reply");
    expect(stop).toHaveBeenCalledOnce();
    await user.click(within(two!).getByRole("button", { name: "Stop Reviewer" }));
    await frame();
    expect(within(two!).getByText("stopped")).toBeTruthy();
    await user.click(button);
    expect(screen.queryByRole("alert")).toBeNull();
    await frame();
    expect(stop.mock.calls).toEqual([
      ["s", run.id],
      ["s", "second"],
      ["s", run.id],
    ]);
    expect(screen.getAllByText("stopped")).toHaveLength(2);
  });

  test("runs remain readable without an agent or Stop capability", async () => {
    const { source, user } = await show(sourceFor([run], false));
    await user.click(disclosure());
    expect(screen.queryByText("Stop")).toBeNull();
    source.listAgents.mockResolvedValue(ok([]));
    await act(async () => listAgents(source));
    expect(disclosure().getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByText("Stop")).toBeNull();
  });

  test("a reconnect or a change of session discards the old control, error and late reply", async () => {
    const { user, source, stop, rerender } = await show();
    const first = deferred<Outcome<void>>();
    const second = deferred<Outcome<void>>();
    stop.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const button = stopButton();
    await user.click(button);
    act(source.reconnect);
    expect(screen.queryByText("Stop")).toBeNull();
    await act(async () => listAgents(source));
    const reconnected = stopButton();
    expect(reconnected).not.toBe(button);
    await act(async () => first.resolve(failed("Late failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(reconnected);
    await act(async () => rerender(view(source, 1)));
    expect(stopButton()).not.toBe(reconnected);
    await act(async () => second.resolve(failed("Late failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  test("control characters are marked in the name, description, progress and failure", () => {
    const item: SubagentItem = {
      ...run,
      name: "Name\u0001",
      description: "Description\u0001",
      progress: { tokens: 0, toolUses: 0, lastTool: "Read\u0001", summary: "Reading\u0001" },
      status: "failed",
      error: "Failed\u0001",
    };
    render(<TimelineEntry item={item} header={false} now={T0} />);
    fireEvent.click(screen.getByRole("button"));
    expect(
      screen.getByRole("article").querySelectorAll('[data-hidden-character="U+0001"]'),
    ).toHaveLength(5);
  });

  describe("Stop against a server", () => {
    const method = "sessions.stopSubagent";
    const serverRun = {
      kind: "subagent",
      id: "run",
      seq: 1,
      rev: 1,
      time: 1,
      name: "Reviewer",
      description: "Read",
      status: "running",
      progress: null,
      result: null,
      resultCut: false,
      duration: null,
      depth: null,
    } as const;
    const listing = (connection: number, stopSubagent = true) =>
      result(
        { agents: [{ ...agent("fake", "Fake"), capabilities: { steer: false, stopSubagent } }] },
        connection,
      );
    const page = { epoch: "e", seq: 1, reset: false, older: false, items: [] };
    const stop = () => stopButton();
    const paint = () => act(() => vi.advanceTimersToNextFrame());

    function Conversation() {
      const source = useSource();
      const session = useSourceState()!.sessions[0]!;
      useListAgentsWhenShown(source, session.id);
      return <Timeline session={session} />;
    }

    const clean: Array<() => void> = [];
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      for (const finish of clean.splice(0)) finish();
    });

    async function desktop() {
      const machines = fakeMachines([localSummary()]);
      const fake = fakeServer(connectedState(1));
      machines.part.server = () => fake.server;
      const store = createMachinesStore(machines.part);
      const merged = mergedSource(store);
      const end = store.start();
      await vi.advanceTimersByTimeAsync(0);
      await act(async () =>
        fake.subscribed(1, {
          epoch: "d",
          seq: 1,
          reset: true,
          entities: [machine("local", 1), sessionEntity("s", 1)],
        }),
      );
      await paint();
      const source = merged.forMachine("local");
      const view = render(
        <SourceProvider source={source}>
          <Conversation />
        </SourceProvider>,
      );
      clean.push(view.unmount, merged.close, end);
      await act(async () => {
        fake.replyTo("agents.list", listing(1));
        fake.replyTo("timeline.subscribe", result(page));
        fake.replyTo("timeline.fetch", result({ items: [serverRun], older: false }));
      });
      expect(stop()).toBeTruthy();
      function reconnect() {
        fake.setState(connectedState(2));
        fake.subscribed(2, { epoch: "d", seq: 1, reset: false, entities: [] });
      }
      return { fake, source, reconnect };
    }

    test("Stop ignores old capabilities when the new listing withdraws Stop", async () => {
      const { fake, reconnect } = await desktop();
      await act(async () => {
        reconnect();
        fake.replyTo("timeline.subscribe", result(page, 2));
        fake.replyTo("agents.list", listing(2, false));
      });
      await paint();
      await act(async () => screen.queryByRole("button", { name: "Stop Reviewer" })?.click());
      expect(fake.waiting()).not.toContain(method);
      expect(screen.queryByText("Stop")).toBeNull();
      await act(async () => fake.replyTo("agents.list", listing(2)));
      fireEvent.click(stop());
      expect(fake.waiting()).toContain(method);
    });
  });
});
