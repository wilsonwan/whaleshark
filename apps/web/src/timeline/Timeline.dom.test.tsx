import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { itemExamples, timelineItemSchema } from "@whaleshark/protocol";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { App } from "../App";
import { createMockDictationSource } from "../dictation/mock-source";
import { DictationProvider } from "../dictation/source";
import type { FileChange, Hunk } from "../diff";
import { createMockGitSource } from "../git/mock-source";
import { resetHistory, showView } from "../history/history";
import { initLayout } from "../layout/layout";
import { createMachinesStore } from "../machines/store";
import { listAgents, useListAgentsWhenShown } from "../new-session/agents";
import type { RequestRecord } from "../requests/model";
import {
  openSessionAt,
  SourceProvider,
  type TimelineListener,
  useSource,
  useSourceState,
  type Session,
  failed,
  ok,
  type Outcome,
  timelineItem,
} from "../sessions";
import { mergedSource } from "../sessions/merged-source";
import { createMockSource, type ItemDraft, olderPageDelay, type Script } from "../sessions/mock";
import { addedFile } from "../sessions/sample-tools";
import { resetOverlays } from "../shell/overlays";
import { createMockTerminalSource } from "../terminals/mock-source";
import { record } from "../terminals/test-data";
import {
  type AgentSource,
  agentWith,
  createAgentSource,
  deferred,
  openSession,
} from "../test/agents";
import { renderApp, sampleSettings, setWindowSize } from "../test/app";
import { fakeMachines, localSummary } from "../test/machines";
import { approvalRequest, questionRequest } from "../test/requests";
import {
  agent,
  connectedState,
  fakeServer,
  liveSource,
  machine,
  result,
  sessionEntity,
} from "../test/server";
import { needing, openItem, project, session, T0 } from "../test/sessions";
import { agentItem, compactionItem, toolItem, userItem } from "../test/timeline";
import { initAppearance } from "../theme";
import { errorLimit } from "./CompactionLine";
import { type EditCall, EditCards, FileActivity } from "./EditCards";
import { TimelineEntry } from "./Items";
import { ClockAhead } from "./Jobs";
import { writeSavedSetting } from "../saved-settings";
import { RequestLine } from "./RequestLine";
import { Timeline } from "./Timeline";
import type {
  AgentSwitch,
  RequestItem,
  SubagentItem,
  Thinking,
  TimelineItem,
  Tool,
  ToolStatus,
} from "./model";
import { checkName, type FileCall, readerRows, turnNames, withRequest } from "./reader";
import { rowsOf } from "./rows-on-page";
import { pathInside, SessionFolderProvider } from "./session-folder";
import { restoreRealTimers } from "../test/timers";

function draw(item: TimelineItem) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

const article = () => screen.getByRole("article");

async function openMessages(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(await screen.findByRole("button", { name: "Session menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Your messages" }));
}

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

  test("a running line leaves out what the step waited for an answer", () => {
    const time = Date.now() - 600_000;
    draw(toolItem(1, tools.command, "running", { time, waited: 535_000 }));
    expect(article().textContent).toMatch(/1m\s*0?5s/);
  });

  test("a running line shows its time from 10 seconds on, by the clock of the server", () => {
    vi.useFakeTimers({ now: T0 });
    const line = (time: number, ahead = 0) => (
      <ClockAhead value={ahead}>
        <TimelineEntry item={toolItem(1, tools.command, "running", { time })} now={T0} />
      </ClockAhead>
    );
    const { rerender } = render(line(T0));
    act(() => void vi.advanceTimersByTime(9_000));
    expect(article().textContent).not.toMatch(/\ds/);
    act(() => void vi.advanceTimersByTime(1_000));
    expect(article().textContent).toContain("10s");
    rerender(line(T0 + 60_000, 60_000));
    expect(article().textContent).toContain("10s");
    restoreRealTimers();
  });

  test("each kind of line shows its verb and subject, and no duration when it was short", () => {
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
      expect(end()).toBeNull();
      unmount();
    }
  });

  test("the subject and right end show only what the tool has, and a line with nothing to show is not a button", () => {
    const shows = (item: TimelineItem, subjectText: string | null, ending: string) => {
      const { unmount } = draw(item);
      if (subjectText !== null) expect(subject().textContent).toBe(subjectText);
      expect(end()?.textContent ?? "").toBe(ending);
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
      shows(toolItem(1, { ...tools.search, results } as Tool), null, words);
    }
    shows(toolItem(1, { kind: "read", path: "a.ts", lines: null }), "a.ts", "");
    const { unmount } = draw(toolItem(1, { ...tools.other, summary: null } as Tool));
    expect(subject().textContent).toBe("");
    expect(article().textContent).toContain("update_plan");
    unmount();
    draw(toolItem(1, tools.other, "declined"));
    expect(article().textContent).toContain("update_plan");
    expect(end()!.textContent).toBe("Declined");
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
          name: `Searched keepalive in packages/ssh, ${ended}, 12 results`,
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
        screen.getByRole("button", { name: `${word} keepalive in packages/ssh, 12 results` }),
      ).toBeTruthy();
      expect(article().textContent).not.toContain("Searched");
      next();
    }
    draw(toolItem(1, { ...tools.command, output: "x", exitCode: 2 } as Tool, "failed"));
    expect(screen.getByRole("button", { name: "Ran pnpm build, failed, Exit 2" })).toBeTruthy();
  });

  describe("details", () => {
    const withOutput = (output: string) =>
      toolItem(1, { kind: "command", command: "pnpm test", output, exitCode: 0 });

    test("a line with output opens and closes on click, Enter and Space, starting closed", async () => {
      const user = userEvent.setup();
      draw(withOutput("all passed"));
      const button = screen.getByRole("button", { name: "Ran pnpm test, done" });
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

    test("only a manual reveal animates, keeping the same panel as the output grows", async () => {
      const entry = (output: string) => <TimelineEntry item={withOutput(output)} now={T0} full />;
      const { rerender } = render(entry("first"));
      const button = screen.getByRole("button", { name: /pnpm test/ });
      const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
      expect(panel.hidden).toBe(false);
      expect(panel.hasAttribute("data-timeline-reveal")).toBe(false);
      await userEvent.click(button);
      expect(panel.hidden).toBe(true);
      expect(panel.querySelector("[tabindex]")).toBeNull();
      await userEvent.click(button);
      expect(panel.hasAttribute("data-timeline-reveal")).toBe(true);
      rerender(entry("first\nsecond"));
      expect(panel.querySelector("[data-output]")!.textContent).toBe("first\nsecond");
      expect(document.activeElement).toBe(button);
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

const openWork = (region: HTMLElement) =>
  region
    .querySelectorAll<HTMLElement>('[data-work][aria-expanded="false"]')
    .forEach((line) => fireEvent.click(line));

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
      <EditCards full edits={[toolItem(1, { kind: "edit", changes: list }, "done") as EditCall]} />,
    );
  const paths = () => [...article().querySelectorAll("bdi")].map((path) => path.textContent);
  const file = (name: RegExp) => screen.getByRole("button", { name });
  const shownLines = () => article().querySelectorAll("[data-line]").length;

  test("one row per changed file, in order, with what happened to it, after the total", async () => {
    cards();
    expect(screen.getAllByRole("button")[0]!.textContent).toBe("6 files changed+50−19");
    const more = screen.getByRole("button", { name: "Show 2 more files" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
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

  test("starts as one line that opens the files", async () => {
    render(<EditCards edits={[toolItem(1, { kind: "edit", changes }, "done") as EditCall]} />);
    const line = screen.getByRole("button");
    expect(line.textContent).toBe("6 files changed+50−19");
    expect(paths()).toEqual([]);
    await userEvent.click(line);
    expect(paths()).toHaveLength(4);
  });

  test("the group and its files control separate panels that close immediately", async () => {
    const user = userEvent.setup();
    cards();
    const group = file(/6 files changed/);
    const panel = document.getElementById(group.getAttribute("aria-controls")!)!;
    const changed = file(/^packages/);
    const diff = document.getElementById(changed.getAttribute("aria-controls")!)!;
    expect(panel.contains(diff)).toBe(true);
    expect(panel.hasAttribute("data-timeline-reveal")).toBe(false);
    expect(diff.hidden).toBe(true);
    await user.click(changed);
    expect(diff.hidden).toBe(false);
    expect(diff.querySelector("[data-line]")).not.toBeNull();
    await user.click(group);
    expect(panel.hidden).toBe(true);
    expect(panel.querySelector("button")).toBeNull();
    await user.keyboard("{Enter}");
    expect(panel.hidden).toBe(false);
    expect(file(/^packages/).getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(group);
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
      expect(line.textContent).toBe("Edittunnel.ts packages/ssh/src" + (word ?? "+48−12"));
      expect(line.querySelector("[data-status]")?.getAttribute("data-status")).toBe(status);
      expect(line.getAttribute("aria-expanded")).toBe(String(status === "failed"));
      if (status !== "failed") await userEvent.click(line);
      const heading = "packages/ssh/src/tunnel.ts+48−12";
      if (status === "done") expect(article().textContent).not.toContain(heading);
      else expect(article().textContent).toContain(heading);
      expect(
        screen.getByRole("button", { name: "Show packages/ssh/src/tunnel.ts in Changes" }),
      ).toBeTruthy();
      unmount();
    }
  });

  test("a small edit starts open with its lines, and a long one opens to them", async () => {
    const edit = (added: number) =>
      toolItem(1, {
        kind: "edit",
        changes: [
          { change: "modified", path: "src/a.ts", binary: false, hunks: [lines(added, 1)] },
        ],
      }) as FileCall;
    const small = render(<FileActivity calls={[edit(3)]} full={false} />);
    expect(small.container.querySelector("[data-lines]")).not.toBeNull();
    small.unmount();
    const quiet = render(<FileActivity calls={[edit(3)]} full={false} quiet />);
    expect(quiet.container.querySelector("[data-lines]")).toBeNull();
    quiet.unmount();
    const long = render(<FileActivity calls={[edit(30)]} full={false} />);
    expect(long.container.querySelector("[data-lines]")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^Edit/ }));
    expect(long.container.querySelector("[data-lines]")).not.toBeNull();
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
        <EditCards
          full
          edits={[toolItem(1, { kind: "edit", changes: list }, "done") as EditCall]}
        />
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
    render(<EditCards full edits={[edit, edit]} />);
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
      const text = "**Hello** $x^2$";
      const { container } = render(<TimelineEntry item={agentItem(1, text)} now={T0} closing />);
      await waitFor(() => expect(container.querySelector(".katex")).toBeTruthy());
      expect(screen.queryByText("Claude Code")).toBeNull();
      fireEvent.click(screen.getByRole("button"));
      await screen.findByRole("button", { name: "Copied" });
      expect(writeText).toHaveBeenCalledWith(text);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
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

test("the request that waits has a row of its own at its place, also when its item is not held", () => {
  const items = [2, 4, 6].map((seq): TimelineItem => ({
    id: `n${seq}`,
    kind: "notice",
    text: "",
    seq,
    rev: seq,
    time: T0,
  }));
  const rows = readerRows(items, "Balanced", true);
  const places = (seq?: number) =>
    withRequest(rows, seq).map((row) =>
      row.kind === "request" ? `card ${row.item?.id ?? "alone"}` : row.kind,
    );
  expect(places()).toEqual(["entry", "entry", "entry"]);
  expect(places(4)).toEqual(["entry", "card n4", "entry"]);
  expect(places(1)).toEqual(["card alone", "entry", "entry", "entry"]);
  expect(places(5)).toEqual(["entry", "entry", "card alone", "entry"]);
  expect(places(9)).toEqual(["entry", "entry", "entry", "card alone"]);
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

  test("one that waits its turn says so and is not a button, and an ended one says how it ended", () => {
    const { article: open, unmount } = line({ details: approval, outcome: "open" });
    expect(open.textContent).toBe("Run this command?Waiting for you");
    expect(open.querySelector("button")).toBeNull();
    unmount();
    for (const [allows, mark, words] of [
      [true, "answered", "You allowed a command once"],
      [false, "refused", "You denied a command"],
    ] as const) {
      const label = allows ? "Approve once" : "Deny";
      const ended = line({ details: approval, outcome: "answered", choice: { label, allows } });
      expect(ended.mark.getAttribute("data-mark")).toBe(mark);
      expect(ended.article.textContent).toBe(words);
      ended.unmount();
    }
  });

  test("a file-only answer appears under its question", async () => {
    line({
      details: question,
      outcome: "answered",
      answers: [
        {
          chosen: [],
          written: null,
          attachments: [{ kind: "file", id: "f", name: "Plan.txt", mediaType: null, size: 4 }],
        },
        { chosen: ["Tests"], written: null },
      ],
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "You answered 2 questions" }));
    expect(screen.getByText("Plan.txt").closest("dd")?.previousElementSibling?.textContent).toBe(
      "Which part first?",
    );
    expect(screen.queryByText("No answer")).toBeNull();
  });

  test("answered and dismissed questions expand, while open questions and single approvals do not", async () => {
    const user = userEvent.setup();
    const { unmount } = line({
      details: question,
      outcome: "answered",
      answers: [
        { chosen: ["Loop"], written: null },
        { chosen: ["Tests", "Lint"], written: "and types" },
      ],
    });
    const button = screen.getByRole("button", { name: "You answered 2 questions" });
    expect(button.textContent).toContain("Loop · Tests, Lint, and types");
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
    await user.click(screen.getByRole("button", { name: "You dismissed 2 questions" }));
    expect(screen.getAllByText("No answer")).toHaveLength(2);
    dismissed.unmount();
    for (const record of [
      { details: question, outcome: "open" },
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
    expect(button.querySelector("svg.lucide-chevron-right")).toBeNull();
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
    expect(article().querySelector("svg.lucide-chevron-right")).toBeNull();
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
    render(
      <EditCards full edits={[toolItem(1, { kind: "edit", changes: [short] }) as EditCall]} />,
    );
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
    const { unmount } = render(<EditCards full edits={[edit]} />);
    const group = screen.getByRole("button", { name: /^1 file changed/ });
    const panel = document.getElementById(group.getAttribute("aria-controls")!)!;
    expect(panel.lastElementChild!.textContent).toBe(note);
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
    restoreRealTimers();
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
  const disclosure = () => screen.getByRole("button", { name: /Reviewer .*Running/ });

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
      "Failed",
      "2501999792h 59m",
      "9,007,199,254,740,991 tools · 9,007,199,254,740,991 tokens",
    ])
      expect(line.textContent).toContain(text);
    expect(line.querySelectorAll('[data-hidden-character="U+202E"]')).toHaveLength(4);
    expect(screen.queryByText("Check")).toBeNull();
    await user.click(line);
    const details = document.getElementById(line.getAttribute("aria-controls")!)!;
    expect(details.textContent).toContain(fill(16000 - report.length));
    expect(details.textContent).toContain("**" + fill(996) + "**");
    expect(details.textContent).toContain("Depth 16");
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
    const line = screen.getByRole("button", { name: /^Subagent Running/ });
    expect(screen.getByRole("button", { name: "Stop Subagent" })).toBeTruthy();
    await user.click(line);
    const article = screen.getByRole("article");
    expect(article.textContent?.replaceAll(" ", "")).toMatch(/^SubagentRunning[\d.]+sStop$/);
    source.write("s", {
      ...initial,
      status: "done",
      depth: 1,
      duration: 0,
      progress: { tokens: 0, toolUses: 0, lastTool: null, summary: null },
    });
    await frame();
    expect(line.textContent).toContain("Done0.0s 0 tools · 0 tokens");
    expect(line.querySelector('[data-status="done"]')).toBeTruthy();
    expect(screen.getByText("Depth 1")).toBeTruthy();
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
    expect(screen.getByText("Stopped")).toBeTruthy();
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
    expect(within(two!).getByText("Stopped")).toBeTruthy();
    await user.click(button);
    expect(screen.queryByRole("alert")).toBeNull();
    await frame();
    expect(stop.mock.calls).toEqual([
      ["s", run.id],
      ["s", "second"],
      ["s", run.id],
    ]);
    expect(screen.getAllByText("Stopped")).toHaveLength(2);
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
        fake.replyTo("timeline.subscribe", result({ ...page, reset: true, items: [serverRun] }));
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

test("leaves Find to the browser and keeps Your messages on an older server", async () => {
  const source = createAgentSource({ sessions: [session("a")], features: [] });
  const { user } = renderApp({ source });
  await openSession();
  const field = screen.getByRole("textbox", { name: "Message" });
  expect(fireEvent.keyDown(field, { key: "f", ctrlKey: true })).toBe(true);
  await user.click(screen.getByRole("button", { name: "Session menu" }));
  expect(screen.queryByRole("menuitem", { name: "Find in conversation" })).toBeNull();
  expect(await screen.findByRole("menuitem", { name: "Your messages" })).toBeTruthy();
});

describe("the timeline in the app", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
      now: T0,
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => {
    restoreRealTimers();
    vi.unstubAllGlobals();
  });

  const minute = 60_000;

  const userDraft = (id: string, text = id, time = T0 - 10 * minute): ItemDraft => ({
    id,
    kind: "user",
    text,
    time,
  });

  function agentDraft(
    id: string,
    text: string,
    fields: Partial<{
      author: string;
      model: string | null;
      streaming: boolean;
      time: number;
    }> = {},
  ): ItemDraft {
    return {
      id,
      kind: "agent",
      author: "Claude Code",
      model: "Opus (High)",
      text,
      streaming: false,
      time: T0 - 9 * minute,
      ...fields,
    };
  }

  function setUp({
    items = [],
    sessions = [session("a")],
    scripts = [],
  }: {
    items?: ItemDraft[];
    sessions?: Session[];
    scripts?: Script[];
  } = {}) {
    const source = createMockSource({
      projects: [],
      sessions,
      timelines: { [sessions[0]!.id]: items },
      scripts,
    });
    setWindowSize(1440, 900, false);
    resetOverlays();
    resetHistory();
    initAppearance();
    initLayout();
    const commits = vi.fn();
    const result = render(
      <Profiler id="app" onRender={commits}>
        <DictationProvider source={createMockDictationSource({ ticker: () => () => {} })}>
          <App desktop={{}} source={source} git={createMockGitSource({ repositories: {} })} />
        </DictationProvider>
      </Profiler>,
    );
    return { source, commits, ...result };
  }

  async function open(id = "a") {
    await act(async () => {
      showView({ kind: "session", id });
      await Promise.resolve();
    });
    return screen.getByRole("region", { name: "Conversation" });
  }

  const nextFrame = () => act(() => vi.advanceTimersByTimeAsync(16));

  const findField = () =>
    screen.getByRole("textbox", { name: "Find in conversation" }) as HTMLInputElement;
  const searchFor = async (value: string) => {
    fireEvent.change(findField(), { target: { value } });
    await act(() => vi.advanceTimersByTimeAsync(150));
  };
  test("Find completes a multi-page scan while the latest reply keeps changing", async () => {
    const { source } = setUp({
      items: [
        userDraft("one", "reef"),
        ...Array.from({ length: 51 }, (_, i) => userDraft("u" + i)),
        agentDraft("live", ""),
      ],
    });
    const read = source.findTimeline;
    const page = deferred<void>();
    const scan = vi.spyOn(source, "findTimeline").mockImplementation(async (id, query, before) => {
      if (before) await page.promise;
      return read(id, query, before);
    });
    const region = await open();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    fireEvent.change(findField(), { target: { value: "reef" } });
    for (let i = 0; i < 6; i++) {
      await act(() => vi.advanceTimersByTimeAsync(80));
      act(() => {
        source.write("a", agentDraft("live", "writing " + i, { streaming: true }));
      });
      await nextFrame();
    }
    expect(scan.mock.calls.map((args) => args[2])).toEqual([undefined, 4]);
    await act(async () => page.resolve());
    expect(screen.getByText("1/1")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay + 200));
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("reef");
  });

  function trackFindScroll() {
    const scroll = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    HTMLElement.prototype.scrollIntoView = scroll;
    onTestFinished(() => {
      if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    });
    return scroll;
  }

  test.each(["growing", "new"])(
    "Find waits when the scan sees a %s reply before its next frame",
    async (kind) => {
      const items =
        kind === "new" ? [userDraft("one")] : [agentDraft("live", "writing", { streaming: true })];
      const { source } = setUp({ items });
      const region = await open();
      const scroll = trackFindScroll();
      const read = source.findTimeline;
      const scan = deferred<void>();
      vi.spyOn(source, "findTimeline").mockImplementationOnce(async (id, query) => {
        await scan.promise;
        return read(id, query);
      });
      fireEvent.keyDown(region, { key: "f", ctrlKey: true });
      await searchFor("reef");
      await act(async () => {
        source.write("a", agentDraft("live", "writing Reef", { streaming: true }));
        scan.resolve();
      });
      expect(screen.getByText("1/1")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(scroll).not.toHaveBeenCalled();
      await nextFrame();
      expect(region.querySelector("[data-current-match]")?.textContent).toBe("Reef");
      expect(scroll).toHaveBeenCalledTimes(1);
      act(() => {
        source.write("a", agentDraft("live", "writing Reef and REEF", { streaming: true }));
      });
      await nextFrame();
      await act(() => vi.advanceTimersByTimeAsync(150));
      expect(screen.getByText("1/2")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Next match" }));
      expect(region.querySelector("[data-current-match]")?.textContent).toBe("REEF");
      expect(scroll).toHaveBeenCalledTimes(2);
    },
  );

  test("Find returns to the only match on every explicit move", async () => {
    setUp({ items: [userDraft("one", "reef")] });
    const region = await open();
    const scroll = trackFindScroll();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("reef");
    const mark = region.querySelector("[data-current-match]");
    expect(mark?.textContent).toBe("reef");
    expect(scroll).toHaveBeenCalledTimes(1);
    for (const move of [
      () => fireEvent.keyDown(findField(), { key: "Enter" }),
      () => fireEvent.keyDown(findField(), { key: "Enter", shiftKey: true }),
      () => fireEvent.click(screen.getByRole("button", { name: "Next match" })),
      () => fireEvent.click(screen.getByRole("button", { name: "Previous match" })),
    ]) {
      scroll.mockClear();
      region.scrollTop += 500;
      fireEvent.scroll(region);
      move();
      expect(scroll.mock.contexts).toEqual([mark]);
      expect(screen.getByText("1/1")).toBeTruthy();
      expect(document.activeElement).toBe(findField());
    }
  });

  test("Find keeps the current mark without scrolling again as the selected reply grows", async () => {
    const { source } = setUp({ items: [agentDraft("live", "reef", { streaming: true })] });
    const region = await open();
    const scroll = trackFindScroll();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("reef");
    const mark = region.querySelector("[data-current-match]");
    expect(mark?.textContent).toBe("reef");
    for (let i = 0; i < 5; i++) {
      act(() => {
        source.write("a", agentDraft("live", "reef and REEF " + i, { streaming: true }));
      });
      await nextFrame();
      expect(region.querySelector("[data-current-match]")).toBe(mark);
      await act(() => vi.advanceTimersByTimeAsync(84));
    }
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(screen.getByText("1/2")).toBeTruthy();
    expect(scroll).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("REEF");
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  test("Find can move into an updated reply before the next scan", async () => {
    const { source } = setUp({ items: [userDraft("one", "reef"), agentDraft("live", "Reef")] });
    const region = await open();
    const scroll = trackFindScroll();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("reef");
    act(() => {
      source.write("a", agentDraft("live", "REEF and Reef", { streaming: true }));
    });
    await nextFrame();
    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(screen.getByText("2/3")).toBeTruthy();
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("REEF");
    expect(scroll).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(findField(), { key: "Enter", shiftKey: true });
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("reef");
    expect(scroll).toHaveBeenCalledTimes(3);
  });

  test("Find waits for the next scan when a revision removed the requested occurrence", async () => {
    const { source } = setUp({ items: [agentDraft("live", "reef and REEF")] });
    const region = await open();
    const scroll = trackFindScroll();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("reef");
    act(() => {
      source.write("a", agentDraft("live", "only reef"));
    });
    await nextFrame();
    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(region.querySelector("[data-current-match]")).toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(screen.getByText("1/1")).toBeTruthy();
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("reef");
  });

  test("a new match elsewhere updates the count without pulling the reader back", async () => {
    const { source } = setUp({ items: [userDraft("one", "reef"), agentDraft("live", "writing")] });
    const region = await open();
    const scroll = trackFindScroll();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("reef");
    expect(scroll).toHaveBeenCalledTimes(1);
    act(() => {
      source.write("a", agentDraft("live", "second reef"));
    });
    await nextFrame();
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(screen.getByText("1/2")).toBeTruthy();
    expect(scroll).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  test("Find preserves underscores in identifiers while reading emphasis", async () => {
    setUp({ items: [agentDraft("one", "_Set_ MAX_RETRY_COUNT in __my_app_config.ts__ to 3")] });
    const region = await open();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("Set MAX_RETRY_COUNT in my_app_config.ts");
    expect(region.querySelector("[data-current-match]")?.textContent).toBe(
      "Set MAX_RETRY_COUNT in my_app_config.ts",
    );
  });

  test("closing Find restores a reply’s link and table", async () => {
    setUp({
      items: [
        agentDraft(
          "one",
          "## Reef\n\n[Details](https://example.org)\n\n| a | b |\n|---|---|\n| x | y |",
        ),
      ],
    });
    const region = await open();
    const formatted = () => {
      expect(region.querySelector("table")).toBeTruthy();
      expect(region.querySelector("a")?.textContent).toBe("Details");
    };
    formatted();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("Reef");
    expect(region.querySelector("[data-current-match]")).toBeTruthy();
    fireEvent.keyDown(findField(), { key: "Escape" });
    expect(region.querySelector("mark")).toBeNull();
    formatted();
  });

  test("the jump buttons leave the upper corner to Find in narrow conversations", async () => {
    setUp({ items: [userDraft("one"), agentDraft("reply", "reply")] });
    const region = await open();
    fakeScroll(region, { scrollHeight: 2000, clientHeight: 500 });
    region.scrollTop = 1500;
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 900;
    fireEvent.scroll(region);
    const buttons = screen.getByRole("button", { name: "Jump to latest" }).parentElement!;
    expect(buttons.classList.contains("top-2")).toBe(true);
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    expect(buttons.classList.contains("bottom-4")).toBe(true);
    expect(buttons.classList.contains("top-2")).toBe(false);
    fireEvent.keyDown(findField(), { key: "Escape" });
    expect(buttons.classList.contains("top-2")).toBe(true);
  });

  test("finds each occurrence across empty pages, folded details, a visual and the plan", async () => {
    const { source } = setUp({
      sessions: [session("a", { plan: [{ text: "Check reef", state: "doing" }] })],
      items: [
        userDraft("first", "Reef, REEF"),
        ...Array.from({ length: 103 }, (_, i) => userDraft("filler" + i)),
        {
          kind: "tool",
          id: "step",
          time: T0,
          status: "done",
          duration: 10,
          tool: { kind: "command", command: "echo", output: "hidden reef", exitCode: 0 },
        },
        agentDraft("reply", "start ".repeat(500) + "**Reef**" + " tail".repeat(500)),
        {
          kind: "page",
          id: "chart",
          page: "chart",
          title: "Chart",
          size: 6,
          time: T0,
          removed: false,
        },
      ],
    });
    act(() => writeSavedSetting("reader.mode", "Minimal"));
    const read = source.findTimeline;
    const scan = vi.spyOn(source, "findTimeline").mockImplementation(async (id, query, before) => {
      const result = await read(id, query, before);
      if (result.ok && !before)
        result.value.matches.push({ item: "chart", seq: 107, rev: 107, count: 1 });
      return result;
    });
    const region = await open();
    const draft = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(draft, { target: { value: "unsent reef" } });
    draft.focus();
    fireEvent.keyDown(draft, { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(findField());
    await searchFor("reef");
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay + 200));
    expect(scan.mock.calls.map((args) => args[2])).toEqual([undefined, 58, 8]);
    const selected = () => document.querySelector("[data-current-match]");
    const move = async (shiftKey = false) => {
      fireEvent.keyDown(findField(), { key: "Enter", shiftKey });
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay + 200));
    };
    expect(screen.getByText("1/6")).toBeTruthy();
    expect(selected()?.textContent).toBe("Reef");
    expect(region.querySelectorAll("mark")).toHaveLength(2);
    await move();
    expect(selected()?.textContent).toBe("REEF");
    await move();
    expect(selected()?.closest("article")?.textContent).toContain("hidden reef");
    await move();
    expect(selected()?.closest("article")?.textContent).toContain("start ");
    await move();
    expect(selected()?.textContent).toContain("Chart");
    await move();
    expect(selected()?.parentElement?.textContent).toContain("Check reef");
    await move();
    expect(screen.getByText("1/6")).toBeTruthy();
    await move(true);
    expect(screen.getByText("6/6")).toBeTruthy();
    fireEvent.keyDown(findField(), { key: "f", metaKey: true });
    expect(findField().selectionStart).toBe(0);
    expect(findField().selectionEnd).toBe(4);
    fireEvent.keyDown(findField(), { key: "Escape" });
    expect(selected()).toBeNull();
    expect(document.activeElement).toBe(draft);
    expect((draft as HTMLTextAreaElement).value).toBe("unsent reef");
  });
  test("opens from the menu, ignores stale searches and retries incomplete results", async () => {
    const { source } = setUp({ items: [userDraft("one", "reef")] });
    const first = deferred<Awaited<ReturnType<typeof source.findTimeline>>>();
    vi.spyOn(source, "findTimeline")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(failed("Offline"));
    await open();
    restoreRealTimers();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Session menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Find in conversation" }));
    expect(document.activeElement).toBe(findField());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await searchFor("old");
    expect(screen.getByText("Searching…")).toBeTruthy();
    await searchFor("reef");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(() => vi.advanceTimersByTimeAsync(150));
    await act(async () => first.resolve(ok({ matches: [] })));
    expect(screen.getByText("1/1")).toBeTruthy();
    await searchFor("   ");
    expect(screen.getByText("0/0")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next match" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Close Find" }));
    expect(screen.queryByRole("search", { name: "Find in conversation" })).toBeNull();
  });

  test("rejects a stale revision and retains the selected occurrence on update", async () => {
    const { source } = setUp({ items: [userDraft("one", "tea tea"), userDraft("two", "tea")] });
    const region = await open();
    vi.spyOn(source, "findTimeline").mockResolvedValueOnce(
      ok({ matches: [{ item: "one", seq: 1, rev: 3, count: 1 }] }),
    );
    fireEvent.keyDown(region, { key: "f", metaKey: true });
    await searchFor("tea");
    expect(region.querySelector("[data-current-match]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(() => vi.advanceTimersByTimeAsync(150));
    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(screen.getByText("2/3")).toBeTruthy();
    act(() => {
      source.write("a", userDraft("one", "Tea TEA tea"));
    });
    await nextFrame();
    await act(() => vi.advanceTimersByTimeAsync(150));
    expect(screen.getByText("2/4")).toBeTruthy();
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("TEA");
  });
  test("closing while a jump is in flight keeps the displayed history", async () => {
    const { source } = setUp({
      items: [
        userDraft("one", "sunbeam"),
        ...Array.from({ length: 110 }, (_, i) => userDraft("latest" + i)),
      ],
    });
    const region = await open();
    const fetch = vi.spyOn(source, "fetchTimeline");
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("sunbeam");
    expect(fetch).toHaveBeenCalledWith("a", 2);
    fireEvent.keyDown(findField(), { key: "Escape" });
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay + 50));
    expect(region.textContent).toContain("latest109");
    expect(region.textContent).not.toContain("sunbeam");
  });
  test("keeps the matching detail readable without highlights after closing Find", async () => {
    setUp({
      items: [
        userDraft("go"),
        {
          id: "step",
          time: T0,
          kind: "tool",
          status: "done",
          duration: 10,
          tool: { kind: "command", command: "test", exitCode: 0, output: "blue shell" },
        },
        agentDraft("last", "Done"),
      ],
    });
    const region = await open();
    fireEvent.keyDown(region, { key: "f", ctrlKey: true });
    await searchFor("blue shell");
    expect(region.querySelector("[data-current-match]")?.textContent).toBe("blue shell");
    fireEvent.keyDown(findField(), { key: "Escape" });
    expect(region.querySelector("mark")).toBeNull();
    expect(region.textContent).toContain("blue shell");
  });

  /** Gives the conversation scroll sizes, since jsdom has no layout. */
  function fakeScroll(region: HTMLElement, sizes: { scrollHeight: number; clientHeight: number }) {
    let top = 0;
    Object.defineProperties(region, {
      scrollHeight: { configurable: true, get: () => sizes.scrollHeight },
      clientHeight: { configurable: true, get: () => sizes.clientHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, sizes.scrollHeight - sizes.clientHeight));
        },
      },
    });
  }

  const articles = (region: HTMLElement) => within(region).queryAllByRole("article");
  const messageText = (article: HTMLElement) =>
    article.querySelector("[data-quote-body]")!.textContent;
  const times = (region: HTMLElement) =>
    [...region.querySelectorAll("time")].map((element) => element.textContent);

  describe("the conversation", () => {
    test("saved display choices update the open session and follow to another session", async () => {
      const thinking = {
        id: "th",
        kind: "thinking",
        text: "Compare the totals",
        time: T0,
        streaming: false,
      } as const;
      const { source } = setUp({ sessions: [session("a"), session("b")], items: [thinking] });
      source.write("b", thinking);
      act(() => writeSavedSetting("reader.mode", "Full"));
      const first = within(await open());
      expect(first.getByText("Reasoning summary")).toBeTruthy();
      expect(first.queryByText(thinking.text)).toBeNull();
      act(() => writeSavedSetting("reader.expandReasoning", true));
      expect(first.getByText(thinking.text)).toBeTruthy();
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      expect(first.queryByText("Reasoning summary")).toBeNull();
      const second = within(await open("b"));
      expect(second.queryByText("Reasoning summary")).toBeNull();
      act(() => writeSavedSetting("reader.mode", "Full"));
      expect(second.getByText(thinking.text)).toBeTruthy();
    });

    test.each([
      ["pause", "Stopped by the pause"],
      ["restart", "Cut off by the restart"],
    ] as const)("a turn that a %s stopped says so, also to a screen reader", async (by, words) => {
      const stopped = { kind: "turn-end", outcome: "stopped", stoppedBy: by } as const;
      setUp({ items: [userDraft("u1", "Go"), { id: "t1", ...stopped, time: T0 - 8 * minute }] });
      const end = within(await open()).getByRole("article", { name: words });
      expect(end.textContent).toBe(words);
      expect(end.querySelector("svg")).not.toBeNull();
    });

    test("is a region named Conversation that is a tab stop, with an article per item, messages in Markdown, a mark for a change of model, and each turn end outcome", async () => {
      const { source } = setUp({
        items: [
          userDraft("u1", "Some **bold** words\nand a second line"),
          agentDraft("a1", "Hi there"),
          agentDraft("a2", "Same model"),
          agentDraft("a3", "Other model", { model: "Sonnet" }),
          agentDraft("a4", "No model", { model: null }),
          { id: "t1", kind: "turn-end", outcome: "stopped", time: T0 - 8 * minute },
          { id: "t2", kind: "turn-end", outcome: "interrupted", time: T0 - 8 * minute },
          {
            id: "t3",
            kind: "turn-end",
            outcome: "failed",
            error: "Out of memory",
            time: T0 - 8 * minute,
          },
        ],
      });
      const region = await open();
      expect(region.tabIndex).toBe(0);
      expect(articles(region).map((item) => item.getAttribute("aria-label"))).toEqual([
        "You",
        "Claude Code",
        "Claude Code",
        "Claude Code",
        "Claude Code",
        "Stopped",
        "Interrupted",
        "Failed",
      ]);
      const message = within(region).getByRole("article", { name: "You" });
      expect(message.querySelector("strong")?.textContent).toBe("bold");
      expect(message.querySelector("br")).not.toBeNull();

      expect(within(region).queryByText("Opus (High)")).toBeNull();
      const mark = within(region).getByText("Sonnet");
      const replies = within(region).getAllByRole("article", { name: "Claude Code" });
      const follows = (a: Node, b: Node) =>
        !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(replies.map((reply) => follows(mark, reply))).toEqual([false, false, true, true]);

      expect(within(region).getByRole("article", { name: "Stopped" }).textContent).toBe("Stopped");
      expect(within(region).getByRole("article", { name: "Interrupted" }).textContent).toBe(
        "Interrupted",
      );
      const failed = within(region).getByRole("article", { name: "Failed" });
      expect(failed.textContent).toBe("The agent stopped because of an error.DetailsTry again");
      const send = vi.spyOn(source, "send");
      await act(async () => {
        fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
      });
      expect(send).toHaveBeenCalledWith("a", "Continue where you stopped.", "start");
    });

    test("a message has its time, with the date when it is not from today", async () => {
      setUp({
        items: [
          userDraft("old", "Undated", 0),
          agentDraft("reply", "Earlier", { time: 0 }),
          userDraft("u1", "Today", new Date(2026, 2, 18, 11, 38).getTime()),
          agentDraft("a1", "Today", { time: new Date(2026, 2, 18, 11, 39).getTime() }),
          userDraft("u2", "Last week", new Date(2026, 2, 12, 9, 4).getTime()),
          agentDraft("a2", "Last week", { time: new Date(2026, 2, 12, 9, 5).getTime() }),
        ],
      });
      const region = await open();
      expect(times(region)).toEqual(["11:38", "11:39", "12 Mar 09:04", "12 Mar 09:05"]);
      const time = region.querySelectorAll("time")[1]!;
      expect(time.getAttribute("datetime")).toBe(new Date(2026, 2, 18, 11, 39).toISOString());
      expect(time.getAttribute("title")).toBe("Wednesday 18 March 2026, 11:39:00");
    });
  });

  describe("streaming", () => {
    const script: Script = {
      session: "a",
      steps: [
        {
          delay: 100,
          add: { id: "a1", kind: "agent", author: "Codex", model: null, text: "", streaming: true },
        },
        { delay: 50, append: { id: "a1", text: "Streaming " } },
        { delay: 50, append: { id: "a1", text: "in **bits**" } },
        { delay: 50, finish: "a1" },
        { delay: 0, state: "done" },
      ],
    };

    test("the time beside Working leaves out what the turn waited", async () => {
      setUp({
        items: [userDraft("u1", "Go", Date.now() - 600_000)],
        sessions: [session("a", { state: "working", workingSince: Date.now() - 65_000 })],
      });
      const region = await open();
      expect(within(region).queryByText("Working")).toBeNull();
      expect(document.querySelector("[data-activity]")?.textContent).toContain("1m");
    });

    test("a message from a script grows as versions arrive, with Working below it while the session works", async () => {
      setUp({
        items: [userDraft("u1")],
        sessions: [session("a", { state: "working" })],
        scripts: [script],
      });
      const region = await open();
      expect(document.querySelector("[data-activity]")?.textContent).toContain("Working");
      await act(() => vi.advanceTimersByTimeAsync(166));
      expect(within(region).getByRole("article", { name: "Codex" }).textContent).toContain(
        "Streaming",
      );
      await act(() => vi.advanceTimersByTimeAsync(50));
      const message = within(region).getByRole("article", { name: "Codex" });
      expect(message.querySelector("strong")?.textContent).toBe("bits");
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(document.querySelector("[data-activity]")).toBeNull();
    });
  });

  describe("the live region", () => {
    test.each(["no switch", "switch in response", "queued switch"])(
      "a cached reply keeps its author until the timeline catches up (%s)",
      async (scenario) => {
        const agentDetails = { fake: { name: "Gardener" }, next: { name: "Keeper" } };
        const { fake, source } = await liveSource({
          entities: [
            sessionEntity("a", 1),
            { kind: "settings", id: "machine", seq: 1, data: { ...sampleSettings, agentDetails } },
          ],
        });
        onTestFinished(() => source.close());
        const show = () =>
          render(
            <SourceProvider source={source}>
              <Timeline session={source.getState()!.sessions[0]!} />
            </SourceProvider>,
          );
        const first = show();
        const page = { epoch: "e", seq: 1, older: false };
        const reply = agentItem(1, "Earlier reply", { author: "Original" });
        await act(async () =>
          fake.replyTo("timeline.subscribe", result({ ...page, reset: true, items: [reply] })),
        );
        expect(screen.getByRole("article", { name: "Gardener" })).toBeTruthy();
        first.unmount();
        if (scenario !== "no switch")
          fake.changed(1, "e1", 1, 2, [sessionEntity("a", 2, { agent: "next" })]);
        show();
        await nextFrame();
        const article = screen.getByText("Earlier reply").closest("article");
        expect(article?.getAttribute("aria-label")).toBe("Original");
        expect(fake.waiting()).not.toContain("timeline.fetch");
        const change: AgentSwitch = {
          kind: "agent-switch",
          id: "switch",
          seq: 2,
          rev: 2,
          time: T0,
          from: { id: "fake", name: "First" },
          to: { id: "next", name: "Second" },
          handover: "Continue",
          leftOut: 0,
        };
        const items = scenario === "switch in response" ? [change] : [];
        await act(async () => {
          if (scenario === "queued switch")
            fake.emit({
              kind: "event",
              connection: 1,
              name: "timeline.changed",
              data: { session: "a", epoch: "e", previous: 1, seq: 2, items: [change] },
            });
          fake.replyTo(
            "timeline.subscribe",
            result({ ...page, reset: false, seq: 1 + items.length, items }),
          );
        });
        expect(article?.getAttribute("aria-label")).not.toBe("Keeper");
        await nextFrame();
        expect(screen.getByRole("article", { name: "Gardener" })).toBe(article);
        expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe("");
      },
    );

    test("renaming a streaming reply's agent changes its article and its one announcement", async () => {
      const { source } = setUp({ items: [userDraft("u1")] });
      const region = await open();
      const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
      const reply = (name: string) => within(region).getByRole("article", { name });
      const draft = agentDraft("a1", "The bulbs", { author: "Original", streaming: true });
      source.write("a", draft);
      await nextFrame();
      const article = reply("Original");
      const subscribe = vi.spyOn(source, "subscribeTimeline");
      const fetch = vi.spyOn(source, "fetchTimeline");
      await act(
        async () =>
          void source.updateSettings({ agentDetails: { "sample-ready": { name: "Gardener" } } }),
      );
      expect(reply("Gardener")).toBe(article);
      expect(live.textContent).toBe("");
      const done = agentDraft("a1", "The bulbs are planted.", { author: "Original" });
      const stored = source.write("a", done);
      await nextFrame();
      expect(messageText(reply("Gardener"))).toBe("The bulbs are planted.");
      expect(stored).toMatchObject(done);
      expect(live.textContent).toBe("Gardener replied");
      const notice = live.firstElementChild;
      source.write("a", done);
      await nextFrame();
      await act(async () => void source.updateSettings({ agentDetails: {} }));
      expect(reply("Original")).toBe(article);
      expect(live.firstElementChild).toBe(notice);
      expect(live.textContent).toBe("Gardener replied");
      source.write("a", agentDraft("a2", "All done.", { author: "Usual name" }));
      await nextFrame();
      expect(messageText(reply("Usual name"))).toBe("All done.");
      expect(Array.from(live.children, (entry) => entry.textContent)).toEqual([
        "Gardener replied",
        "Usual name replied",
      ]);
      expect(subscribe).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

    test('says nothing for items present on open or for thinking, "<author> replied" once a message stops streaming, and the outcome of a turn end', async () => {
      const { source } = setUp({
        items: [
          userDraft("u1"),
          agentDraft("a0", "Done earlier"),
          { id: "t0", kind: "turn-end", outcome: "stopped", time: T0 },
        ],
      });
      const region = await open();
      const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
      await nextFrame();
      expect(live.textContent).toBe("");
      const thinking = { id: "th", kind: "thinking", text: "Hm", time: T0 } as const;
      source.write("a", { ...thinking, streaming: true });
      await nextFrame();
      source.write("a", { ...thinking, streaming: false });
      await nextFrame();
      expect(live.textContent).toBe("");
      for (const text of ["A", "AB", "ABC"]) {
        source.write("a", agentDraft("a1", text, { author: "Codex", streaming: true }));
        await nextFrame();
      }
      expect(live.textContent).toBe("");
      source.write("a", agentDraft("a1", "ABC", { author: "Codex", streaming: false }));
      await nextFrame();
      expect(live.textContent).toBe("Codex replied");
      source.write("a", { id: "t1", kind: "turn-end", outcome: "failed", error: "Boom", time: T0 });
      await nextFrame();
      expect(live.textContent).toBe("Codex repliedFailed");
    });
  });

  describe("a reload", () => {
    async function openReloadable(items: ItemDraft[]) {
      const { source } = setUp({ items });
      const listeners = new Set<TimelineListener>();
      const subscribe = source.subscribeTimeline;
      vi.spyOn(source, "subscribeTimeline").mockImplementation((id, listener) => {
        listeners.add(listener);
        const stop = subscribe(id, listener);
        return () => {
          listeners.delete(listener);
          stop();
        };
      });
      const region = await open();
      const listener = (): TimelineListener => ({
        quickReply: (reply) => listeners.forEach((one) => one.quickReply?.(reply)),
        item: (item) => listeners.forEach((one) => one.item(item)),
        reload: (page) => listeners.forEach((one) => one.reload(page)),
      });
      return { source, region, listener };
    }

    test("a quick reply grows below its message without moving a reader who scrolled up", async () => {
      const { region, listener } = await openReloadable([
        agentDraft("a1", "Working"),
        userDraft("u1", "Why?"),
      ]);
      const sizes = { scrollHeight: 2000, clientHeight: 500 };
      fakeScroll(region, sizes);
      region.scrollTop = 1500;
      fireEvent.scroll(region);
      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 300;
      fireEvent.scroll(region);
      for (const text of ["Passed", "Passed on."]) {
        sizes.scrollHeight += 100;
        act(() =>
          listener().quickReply!({
            session: "a",
            message: "u1",
            text,
            complete: text.endsWith("."),
          }),
        );
        await nextFrame();
        expect(articles(region).at(-1)!.textContent).toContain("Quick reply · " + text);
        expect(region.scrollTop).toBe(300);
      }
    });

    test("replaces the items with its page, goes to the end and follows, and says nothing", async () => {
      const { region, listener } = await openReloadable([
        userDraft("u1", "Old question"),
        agentDraft("a1", "Old answer"),
      ]);
      const sizes = { scrollHeight: 2000, clientHeight: 500 };
      fakeScroll(region, sizes);
      region.scrollTop = 1500;
      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 200;
      fireEvent.scroll(region);
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

      act(() =>
        listener().reload({
          items: [userItem(10, "New question"), agentItem(11, "New answer")],
          hasOlder: false,
        }),
      );
      expect(articles(region).map(messageText)).toEqual(["New question", "New answer"]);
      expect(region.scrollTop).toBe(1500);
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

      sizes.scrollHeight = 2400;
      act(() => listener().item(userItem(12, "Next")));
      await nextFrame();
      expect(region.scrollTop).toBe(1900);
      expect(region.parentElement!.querySelector('[aria-live="polite"]')!.textContent).toBe("");
    });
  });

  describe("a visual in the conversation", () => {
    const visual = { kind: "page", id: "v", page: "v", title: "Chart", size: 6, time: T0 } as const;

    test("keeps what is read in place when it starts above the view and changes its height", async () => {
      const { source } = setUp({
        items: [
          { ...visual, removed: false },
          agentDraft("a1", "Read this"),
          agentDraft("a2", "More"),
        ],
      });
      const region = await open();
      fakeScroll(region, { scrollHeight: 3000, clientHeight: 500 });
      let height = 800;
      const rows = [...region.querySelectorAll<HTMLElement>("[data-seq]")];
      const tops = [() => 0, () => height, () => height + 300];
      const ends = [() => height, () => height + 300, () => height + 600];
      for (const [index, row] of rows.entries())
        for (const element of [row, ...row.querySelectorAll<HTMLElement>("[data-body]")])
          vi.spyOn(element, "getBoundingClientRect").mockImplementation(
            () =>
              new DOMRect(
                0,
                tops[index]!() - region.scrollTop,
                700,
                ends[index]!() - tops[index]!(),
              ),
          );
      vi.spyOn(
        region.querySelector<HTMLElement>("[data-rows]")!,
        "getBoundingClientRect",
      ).mockImplementation(() => new DOMRect(0, -region.scrollTop, 700, ends[2]!()));
      region.scrollTop = 2500;
      fireEvent.scroll(region);
      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 600;
      fireEvent.scroll(region);
      const before = rows[1]!.getBoundingClientRect().top;
      height = 460;
      source.write("a", agentDraft("a3", "Later"));
      await nextFrame();
      expect(rows[1]!.getBoundingClientRect().top).toBe(before);
    });

    test("scrolling up over it stops following the end", async () => {
      const { source } = setUp({
        items: [{ ...visual, removed: false }, agentDraft("a1", "Text")],
      });
      const region = await open();
      const sizes = { scrollHeight: 2000, clientHeight: 500 };
      fakeScroll(region, sizes);
      region.scrollTop = 1500;
      fireEvent.scroll(region);
      const query = region.querySelector.bind(region);
      vi.spyOn(region, "querySelector").mockImplementation((selector: string) =>
        selector === "webview:hover" ? region : query(selector),
      );
      region.scrollTop = 900;
      fireEvent.scroll(region);
      sizes.scrollHeight = 2400;
      source.write("a", agentDraft("a2", "Next"));
      await nextFrame();
      expect(region.scrollTop).toBe(900);
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    });
  });

  describe("following the end", () => {
    test("a tool revision stays before its independent notice, and notices respect scrolling", async () => {
      const tool = {
        kind: "other",
        name: "show_message",
        summary: "Check",
        input: "scrubbed",
        output: null,
      } as const;
      const { source } = setUp({ items: [toolItem(1, tool, "running")] });
      const region = await open();
      expect(within(region).queryByRole("note")).toBeNull();
      const sizes = { scrollHeight: 1500, clientHeight: 500 };
      fakeScroll(region, sizes);
      source.write("a", { kind: "notice", id: "n1", time: T0, text: "First" });
      await nextFrame();
      expect(region.scrollTop).toBe(1000);
      fireEvent.wheel(region, { deltaY: -200 });
      region.scrollTop = 400;
      fireEvent.scroll(region);
      sizes.scrollHeight = 2000;
      source.write("a", toolItem(1, { ...tool, output: "Finished", outputTruncated: true }));
      source.write("a", { kind: "notice", id: "n2", time: T0, text: "Second" });
      await nextFrame();
      expect(region.scrollTop).toBe(400);
      openWork(region);
      expect(
        [...region.querySelectorAll("[data-seq]")].map((row) => row.getAttribute("data-seq")),
      ).toEqual(["1", "2", "4"]);
      expect(
        within(region)
          .getAllByRole("note")
          .map((note) => note.textContent),
      ).toEqual(["First", "Second"]);
      const line = within(region).getByRole("button", { name: /show_message.*Check/ });
      expect(line.querySelector('[data-status="done"]')).toBeTruthy();
      const details = within(region).getByRole("region", { name: "Details" });
      expect(details.textContent).toBe("scrubbedEarlier output not shownFinished");
    });

    test('"Jump to latest" shows when the user scrolls away, gains a dot for a new item, and follows again', async () => {
      const { source } = setUp({ items: [userDraft("u1"), agentDraft("a1", "Reply")] });
      const region = await open();
      const sizes = { scrollHeight: 2000, clientHeight: 500 };
      fakeScroll(region, sizes);
      source.write("a", userDraft("u2"));
      await nextFrame();
      expect(region.scrollTop).toBe(1500);
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();

      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 1000;
      fireEvent.scroll(region);
      const jump = screen.getByRole("button", { name: "Jump to latest" });
      expect(jump.getAttribute("aria-label")).toBe("Jump to latest");
      expect(jump.title).toBe("Jump to latest");
      expect(jump.querySelector("[data-new]")).toBeNull();
      expect(jump.hasAttribute("aria-description")).toBe(false);
      source.write("a", agentDraft("a1", "Revised reply"));
      await nextFrame();
      expect(jump.querySelector("[data-new]")).toBeNull();

      sizes.scrollHeight = 2400;
      source.write("a", agentDraft("a2", "While away"));
      await nextFrame();
      expect(region.scrollTop).toBe(1000);
      const dot = jump.querySelector("[data-new]");
      expect(dot).not.toBeNull();
      expect(jump.getAttribute("aria-description")).toBe("New activity below");
      source.write("a", agentDraft("a3", "More while away"));
      await nextFrame();
      expect(jump.querySelector("[data-new]")).toBe(dot);

      const smoothScroll = vi.fn();
      region.scrollTo = smoothScroll;
      jump.focus();
      fireEvent.click(jump);
      expect(smoothScroll).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(region);
      expect(region.scrollTop).toBe(1900);
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
      sizes.scrollHeight = 2600;
      source.write("a", userDraft("u3"));
      await nextFrame();
      expect(region.scrollTop).toBe(2100);
    });

    test("growth while following keeps the end in view, and a scroll back near the end follows again", async () => {
      const { source } = setUp({ items: [userDraft("u1")] });
      const region = await open();
      const sizes = { scrollHeight: 1000, clientHeight: 500 };
      fakeScroll(region, sizes);
      sizes.scrollHeight = 1200;
      source.write("a", agentDraft("a1", "Grows"));
      await nextFrame();
      expect(region.scrollTop).toBe(700);

      fireEvent.keyDown(region, { key: "PageUp" });
      region.scrollTop = 200;
      fireEvent.scroll(region);
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

      fireEvent.wheel(region, { deltaY: 100 });
      region.scrollTop = 660;
      fireEvent.scroll(region);
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
    });
  });

  test("a search result opens a cancelled question for reading only", async () => {
    const { id, ...details } = questionRequest();
    const { source } = setUp({
      items: [
        userDraft("u1"),
        { kind: "request", id, request: id, time: T0, details, outcome: "cancelled" },
      ],
    });
    const region = await open();
    act(() => openSessionAt(source, session("a"), 2));
    const target = region.querySelector<HTMLElement>("[data-target]")!;
    const button = within(target).getByRole("button", {
      name: "The request about 2 questions ended without an answer",
    });
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(within(target).getByText("Which part first?")).toBeTruthy();
    expect(within(target).getByText("Which checks?")).toBeTruthy();
    expect(within(target).getAllByText("No answer")).toHaveLength(2);
    expect(target.querySelectorAll("button, input, textarea, select")).toHaveLength(1);
  });

  const reports = (): ItemDraft[] =>
    ["First", "Second", "Third"].flatMap((word, index): ItemDraft[] => [
      {
        id: "u" + index,
        kind: "user",
        text: "Update " + index,
        time: T0,
        turn: { model: null, effort: null },
        ...(index === 1
          ? { from: { session: "child" }, text: 'Subagent "Build" (child) ended its turn: ready' }
          : { automatic: "watch", automaticId: "45" }),
      },
      agentDraft("a" + index, word + " report"),
    ]);

  test("earlier reports open in place, follow the local choice and reveal a search result", async () => {
    restoreRealTimers();
    const { source } = setUp({ items: reports() });
    const region = await open();
    const user = userEvent.setup();
    const button = () => within(region).getByRole("button", { name: "2 earlier reports" });
    const order = () =>
      [...region.querySelectorAll("[data-seq]")].map((row) => row.getAttribute("data-seq"));
    const original = order();
    expect(original).toHaveLength(6);
    act(() => writeSavedSetting("reader.foldReports", true));
    expect(button().getAttribute("aria-expanded")).toBe("false");
    expect(within(region).queryByText("Second report")).toBeNull();
    within(region).getByText("Third report");
    await user.click(button());
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(order()).toEqual(original);
    await user.keyboard("{Enter}");
    expect(button().getAttribute("aria-expanded")).toBe("false");
    await user.keyboard(" ");
    expect(order()).toEqual(original);
    await user.click(button());
    act(() => writeSavedSetting("reader.mode", "Full"));
    expect(order()).toEqual(original);
    act(() => writeSavedSetting("reader.mode", "Minimal"));
    expect(button().getAttribute("aria-expanded")).toBe("false");
    act(() => openSessionAt(source, session("a"), 4));
    expect(region.querySelector("[data-target]")?.textContent).toContain("Second report");
    expect(button().getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button());
    act(() => writeSavedSetting("reader.foldReports", false));
    expect(order()).toEqual(original);
  });

  test("loading older reports keeps the group open and the same answer in view", async () => {
    const items = Array.from({ length: 40 }, (_, i) => i + 1).flatMap((n): ItemDraft[] => [
      {
        id: "u" + n,
        kind: "user",
        text: "Update " + n,
        time: T0,
        turn: { model: null, effort: null },
        automatic: "watch",
        automaticId: "45",
      },
      agentDraft("a" + n, "Answer " + n),
    ]);
    setUp({ items });
    const region = await open();
    act(() => writeSavedSetting("reader.foldReports", true));
    const page = within(region);
    fireEvent.click(page.getByRole("button", { name: "24 earlier reports" }));
    const answer = page.getByText("Answer 16");
    fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
    fireEvent.wheel(region, { deltaY: -100 });
    fireEvent.scroll(region);
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));

    const button = page.getByRole("button", { name: "39 earlier reports" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(page.getByText("Answer 16")).toBe(answer);
    page.getByText("Answer 1");
    fireEvent.click(button);
    expect(page.queryByText("Answer 16")).toBeNull();
    page.getByText("Answer 40");
  });

  test.each(["stopped", "error"] as const)(
    "a %s session cannot replace an earlier report with a partial answer",
    async (state) => {
      setUp({ items: reports().slice(0, 4), sessions: [session("a", { state })] });
      const region = await open();
      act(() => writeSavedSetting("reader.foldReports", true));
      within(region).getByText("First report");
      within(region).getByText("Second report");
    },
  );

  test("earlier reports stay visible in project conversations", async () => {
    setUp({
      items: reports(),
      sessions: [session("a", { mission: { id: "project", part: "thread" } })],
    });
    const region = await open();
    act(() => writeSavedSetting("reader.foldReports", true));
    expect(within(region).queryByText("2 earlier reports")).toBeNull();
    within(region).getByText("First report");
  });

  test("a quote opens earlier reports and lands on the original answer", async () => {
    setUp({
      items: [
        ...reports(),
        {
          id: "sent",
          kind: "user",
          text: "> First\n\nWhy?",
          time: T0,
          turn: { model: null, effort: null },
          quotes: [{ item: "a0", seq: 2, start: 0, end: 5 }],
        },
      ],
    });
    const region = await open();
    act(() => writeSavedSetting("reader.foldReports", true));
    expect(within(region).queryByText("First report")).toBeNull();
    fireEvent.click(within(region).getByTitle("Go to answer"));
    expect(region.querySelector("[data-target]")?.textContent).toContain("First report");
  });

  test("a search result reveals the matching intermediate answer in Minimal", async () => {
    const { source } = setUp({
      items: [
        userDraft("question"),
        agentDraft("a1", "First answer"),
        { id: "th", kind: "thinking", text: "Check the figures", streaming: false, time: T0 },
        agentDraft("a2", "Last answer"),
      ],
    });
    const region = await open();
    act(() => writeSavedSetting("reader.mode", "Minimal"));
    expect(screen.queryByText("First answer")).toBeNull();
    act(() => openSessionAt(source, session("a"), 2));
    expect(region.querySelector("[data-target]")?.textContent).toContain("First answer");
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(within(region).getByText("First answer")).toBeTruthy();
  });

  test("a quote reveals an answer hidden in Minimal", async () => {
    setUp({
      items: [
        agentDraft("a1", "First answer"),
        { id: "th", kind: "thinking", text: "Check the figures", streaming: false, time: T0 },
        agentDraft("a2", "Last answer"),
        {
          kind: "user",
          id: "sent",
          text: "> First\n\nWhy?",
          time: T0,
          quotes: [{ item: "a1", seq: 1, start: 0, end: 7 }],
        },
      ],
    });
    const region = await open();
    act(() => writeSavedSetting("reader.mode", "Minimal"));
    expect(screen.queryByText("First answer")).toBeNull();
    fireEvent.click(within(region).getByTitle("Go to answer"));
    expect(region.querySelector("[data-target]")?.textContent).toContain("First answer");
  });

  describe("older items", () => {
    test("a second jump to a reply still uses the switch from the first page", async () => {
      const items: ItemDraft[] = Array.from({ length: 200 }, (_, i) => userDraft("u" + i));
      items[89] = agentDraft("answer", "Earlier reply", { author: "Original" });
      items[94] = {
        id: "switch",
        kind: "agent-switch",
        from: { id: "first", name: "First" },
        to: { id: "sample-ready", name: "Second" },
        time: T0,
        handover: "Continue",
        leftOut: 0,
      };
      const { source } = setUp({ items });
      const region = await open();
      await act(
        async () => void source.updateSettings({ agentDetails: { first: { name: "Gardener" } } }),
      );
      const jump = async (seq: number) => {
        act(() => openSessionAt(source, session("a"), seq));
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        const reply = within(region).getByText("Earlier reply").closest("article");
        expect(reply?.getAttribute("aria-label")).toBe("Gardener");
      };
      await jump(95);
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      expect(within(region).queryByText("Earlier reply")).toBeNull();
      await jump(90);
      expect(region.parentElement!.querySelector('[aria-live="polite"]')!.textContent).toBe("");
    });

    test("an earlier reply keeps its author until its switch loads, then follows that agent's name", async () => {
      const { source } = setUp({
        items: [
          agentDraft("earlier", "First reply", { author: "Original" }),
          {
            id: "switch",
            kind: "agent-switch",
            from: { id: "sample-careful", name: "First" },
            to: { id: "sample-ready", name: "Second" },
            time: T0,
            handover: "Keep going",
            leftOut: 0,
          },
          ...Array.from({ length: 50 }, (_, i) => userDraft("u" + i)),
          agentDraft("latest", "Second reply", { author: "Original" }),
        ],
      });
      const region = await open();
      const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
      const reply = (name: string) => within(region).getByRole("article", { name });
      const current = { "sample-ready": { name: "Gardener" } };
      await act(
        async () =>
          void source.updateSettings({
            agentDetails: { ...current, "sample-careful": { name: "Keeper" } },
          }),
      );
      expect(messageText(reply("Gardener"))).toBe("Second reply");
      expect(within(region).queryByText("First reply")).toBeNull();
      act(() => openSessionAt(source, session("a"), 1));
      fakeScroll(region, { scrollHeight: 500, clientHeight: 500 });
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      const earlier = reply("Original");
      expect(messageText(earlier)).toBe("First reply");
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(reply("Keeper")).toBe(earlier);
      expect(messageText(reply("Gardener"))).toBe("Second reply");
      const handover = within(region).getByRole("button", { name: "Show handover for Second" });
      expect(handover.textContent).toBe("Switched from First to Second");
      await act(async () => void source.updateSettings({ agentDetails: current }));
      expect(reply("Original")).toBe(earlier);
      expect(messageText(reply("Gardener"))).toBe("Second reply");
      expect(live.textContent).toBe("");
    });

    test.each(["answer", "gone"])(
      "a quote loads its place and only marks the same answer (%s)",
      async (item) => {
        const items: ItemDraft[] = [
          agentDraft("answer", "The source"),
          ...Array.from({ length: 105 }, (_, i) => userDraft("u" + i)),
          {
            kind: "user",
            id: "sent",
            time: T0,
            text: "> source\n\n> source\n\nWhy?",
            quotes: [{ item, seq: 1, start: 0, end: 8 }],
          },
        ];
        setUp({ items });
        const region = await open();
        expect(screen.queryByText("The source")).toBeNull();
        const link = within(region).getByTitle("Go to answer");
        expect(link.textContent).toBe("source");
        expect(region.querySelector("blockquote")?.textContent).toBe("source");
        fireEvent.click(link);
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 3 + 50));
        const target = () => region.querySelector("[data-target]");
        if (item === "gone") {
          expect(target()).toBeNull();
          expect(within(region).queryByTitle("Go to answer")).toBeNull();
        } else {
          expect(target()?.textContent).toContain("The source");
          expect(target()?.classList.contains("outline-transparent")).toBe(false);
          await act(() => vi.advanceTimersByTimeAsync(2000));
          expect(target()).toBeNull();
        }
      },
    );
    function longSetUp(count: number) {
      const items = Array.from({ length: count }, (_, index) => userDraft(`u${index + 1}`));
      const result = setUp({ items });
      const fetches = vi.spyOn(result.source, "fetchTimeline");
      return { ...result, fetches };
    }

    test.each(["reconnect", "reconnect after scrolling", "retry"])(
      "a failed search jump waits for the matching message on %s",
      async (recovery) => {
        const items = Array.from({ length: 105 }, (_, i) => userDraft(`u${i + 1}`));
        const source = createAgentSource({ sessions: [session("a")], timelines: { a: items } });
        renderApp({ source });
        const region = await open();
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
        const fetches = vi.spyOn(source, "fetchTimeline");
        fetches.mockRejectedValueOnce(new Error("Failed"));
        act(() => openSessionAt(source, session("a"), 1));
        if (recovery !== "retry") act(source.disconnect);
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
        expect(fetches.mock.calls).toEqual([["a", 2]]);
        expect(region.querySelector("[data-target]")).toBeNull();

        if (recovery === "reconnect after scrolling") {
          fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
          fireEvent.wheel(region, { deltaY: -100 });
          fireEvent.scroll(region);
        }
        if (recovery === "retry")
          fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        else act(() => source.reconnect());
        expect(fetches.mock.calls.slice(1)).toEqual([["a", 2]]);
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        expect(region.querySelector("[data-target]")?.getAttribute("data-seq")).toBe("1");
      },
    );

    test("the retry button stays outside the floating navigation when scrolled up", async () => {
      const { source, fetches } = longSetUp(105);
      const region = await open();
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      vi.spyOn(region, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5000, 600, 500));
      region.scrollTop = 4500;
      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 4000;
      fireEvent.scroll(region);
      fetches.mockRejectedValueOnce(new Error("Failed"));
      act(() => openSessionAt(source, session("a"), 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      const jump = screen.getByRole("button", { name: "Jump to latest" });
      const retry = screen.getByRole("button", { name: "Try again" });
      const bounds = jump.closest(".absolute")!.closest(".relative")!;
      expect(bounds.contains(region)).toBe(true);
      expect(bounds.contains(retry)).toBe(false);
    });

    test("Resume uses the ordinary start request on a server with no optional features", async () => {
      const { fake, source } = await liveSource({
        state: connectedState(1, "0.0.0", []),
        entities: [sessionEntity("a", 1, { state: "stopped" })],
      });
      onTestFinished(() => source.close());
      renderApp({ source });
      const region = await open();
      const stopped = {
        id: "end",
        seq: 2,
        rev: 2,
        time: T0,
        kind: "turn-end",
        outcome: "interrupted",
      };
      await act(async () => {
        fake.replyTo(
          "timeline.subscribe",
          result({
            epoch: "e",
            seq: 2,
            reset: true,
            older: false,
            items: [userItem(1), stopped],
          }),
        );
      });
      await nextFrame();
      expect(within(region).getByText("Interrupted")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Resume" }));
      const text = "Continue where you stopped.";
      expect(
        fake.requests
          .filter(({ method }) => method === "sessions.send")
          .map(({ params }) => params),
      ).toEqual([{ session: "a", text }]);
      await act(async () => {
        fake.replyTo("sessions.send", result({}));
        fake.emit({
          kind: "event",
          connection: 1,
          name: "timeline.changed",
          data: {
            session: "a",
            epoch: "e",
            previous: 2,
            seq: 3,
            items: [{ id: "u3", kind: "user", seq: 3, rev: 3, time: T0, text }],
          },
        });
      });
      await nextFrame();
      expect(within(region).getByText(text)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    });

    test("a jump into detached history hides Resume until the live conversation returns", async () => {
      const stopped = session("a", { state: "stopped" });
      const { source } = setUp({
        sessions: [stopped],
        items: [
          ...Array.from({ length: 200 }, (_, i) => userDraft("u" + (i + 1))),
          { id: "end", time: T0, kind: "turn-end", outcome: "stopped" },
        ],
      });
      const region = await open();
      fakeScroll(region, { scrollHeight: 3000, clientHeight: 500 });
      const resume = () => screen.queryByRole("button", { name: "Resume" });
      expect(resume()).toBeTruthy();
      act(() => openSessionAt(source, stopped, 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).getByText("u1")).toBeTruthy();
      expect(resume()).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(resume()).toBeTruthy();
    });

    test("leaving a conversation cancels a failed search jump", async () => {
      const { source } = setUp({
        sessions: [session("a"), session("b")],
        items: Array.from({ length: 105 }, (_, i) => userDraft(`u${i + 1}`)),
      });
      await open();
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      vi.spyOn(source, "fetchTimeline").mockRejectedValueOnce(new Error("Failed"));
      act(() => openSessionAt(source, session("a"), 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      await open("b");
      const region = await open("a");
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      expect(region.querySelector("[data-target]")).toBeNull();
    });

    test.each(["wheel", "button"])(
      "retry a failed conversation page that fits with the %s",
      async (method) => {
        const { source } = setUp({
          items: Array.from({ length: 200 }, (_, i) => userDraft("u" + (i + 1))),
        });
        const region = await open();
        const fetch = source.fetchTimeline;
        let offline = true;
        const fetches = vi
          .spyOn(source, "fetchTimeline")
          .mockImplementation((id, before) =>
            offline && before === 52 ? Promise.reject(new Error("Offline")) : fetch(id, before),
          );
        act(() => openSessionAt(source, session("a"), 1));
        fakeScroll(region, { scrollHeight: 500, clientHeight: 500 });
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        expect(within(region).getByText("u1")).toBeTruthy();
        expect(within(region).queryByText("u2")).toBeNull();
        expect(fetches).toHaveBeenCalledWith("a", 52);
        const attempts = fetches.mock.calls.length;
        const retry = screen.getByRole("button", { name: "Try again" });
        expect(screen.getByText("Could not load newer messages.")).toBeTruthy();
        offline = false;
        if (method === "button") fireEvent.click(retry);
        else fireEvent.wheel(region, { deltaY: 100 });
        expect(fetches.mock.calls.length).toBe(attempts + 1);
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        expect(within(region).queryByText("u2")).toBeTruthy();
        expect(screen.queryByText("Could not load newer messages.")).toBeNull();
      },
    );

    test("sending cancels an outstanding jump", async () => {
      const { source, fetches } = longSetUp(300);
      const region = await open();
      fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
        target: { value: "New question" },
      });
      act(() => openSessionAt(source, session("a"), 1));
      expect(fetches).toHaveBeenCalledWith("a", 2);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      expect(fetches.mock.calls.filter(([, before]) => before === 2)).toHaveLength(1);
      expect(within(region).getByText("New question")).toBeTruthy();
    });

    test("Jump to latest cancels a failed second destination", async () => {
      const { source } = setUp({
        items: Array.from({ length: 300 }, (_, i) => userDraft("u" + (i + 1))),
      });
      const region = await open();
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      act(() => openSessionAt(source, session("a"), 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      expect(within(region).getByText("u1")).toBeTruthy();
      const fetch = source.fetchTimeline;
      const fetches = vi.spyOn(source, "fetchTimeline");
      fetches.mockImplementation((id, before) =>
        before === 160 ? Promise.reject(new Error("Failed")) : fetch(id, before),
      );
      act(() => openSessionAt(source, session("a"), 159));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      expect(fetches).toHaveBeenCalledWith("a", 160);
      expect(screen.queryByRole("button", { name: "Try again" })).toBeTruthy();
      fetches.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 2));
      expect(fetches).not.toHaveBeenCalledWith("a", 160);
      expect(within(region).getByText("u300")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });

    test("joining the live page below a search result keeps unseen replies unread", async () => {
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      onTestFinished(() => focus.mockRestore());
      const { source } = longSetUp(100);
      const seen = vi.spyOn(source, "markSeen");
      const region = await open();
      const sizes = { scrollHeight: 500, clientHeight: 500 };
      fakeScroll(region, sizes);
      act(() => openSessionAt(source, session("a"), 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).queryByText("u100")).toBeNull();
      act(() => source.put({ sessions: [session("a", { unread: true })] }));

      sizes.scrollHeight = 5000;
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).getByText("u100")).toBeTruthy();
      expect(seen).not.toHaveBeenCalled();
      region.scrollTop = 4500;
      fireEvent.scroll(region);
      expect(seen).toHaveBeenCalledWith("a");
    });

    test("opens an old result before loading the intervening messages", async () => {
      const { source, fetches } = longSetUp(3000);
      const region = await open();
      fetches.mockClear();
      act(() => openSessionAt(source, session("a"), 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(region.querySelector("[data-target]")?.textContent).toContain("u1");
      expect(fetches.mock.calls.length).toBeLessThanOrEqual(2);
      expect(within(region).queryByText("u3000")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).getByText("u3000")).toBeTruthy();
      expect(within(region).queryByText("u1")).toBeNull();
    });

    test("keeps pending approvals available while reading an old result", async () => {
      const first = approvalRequest("first");
      const entry = needing("a", "approval", T0, {}, first, 151);
      const { source } = setUp({
        sessions: [entry],
        items: [
          ...Array.from({ length: 150 }, (_, i) => userDraft("u" + i)),
          openItem(first),
          openItem(approvalRequest("second")),
        ],
      });
      const region = await open();
      const next = () => screen.queryByRole("button", { name: "1 of 2 · Next request" });
      expect(next()).toBeTruthy();
      act(() => openSessionAt(source, entry, 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(region.querySelector("[data-target]")?.textContent).toContain("u0");
      expect(within(region).queryByText("u75")).toBeNull();
      expect(next()).toBeTruthy();
    });

    test("looking up an old approval leaves the latest messages in view", async () => {
      const request = approvalRequest();
      const entry = needing("a", "approval", T0, {}, request);
      const { source } = setUp({
        sessions: [entry],
        items: [
          openItem(request),
          openItem(approvalRequest("second")),
          ...Array.from({ length: 210 }, (_, i) => userDraft("u" + i)),
        ],
      });
      const fetches = vi.spyOn(source, "fetchTimeline");
      const region = await open();
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 5));
      expect(screen.queryByRole("button", { name: "1 of 2 · Next request" })).toBeTruthy();
      expect(within(region).queryByText("u209")).toBeTruthy();
      expect(within(region).queryByText("u77")).toBeNull();
      const calls = () => fetches.mock.calls.filter(([, before]) => before === 13).length;
      const initial = calls();
      expect(initial).toBeGreaterThan(0);
      act(() => openSessionAt(source, entry, 80));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 5));
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay * 5));
      expect(within(region).queryByText("u209")).toBeTruthy();
      expect(calls()).toBe(initial);
    });

    test("an older request waits for reconnection before loading its conversation link", async () => {
      const request = approvalRequest();
      const items = [
        openItem(request),
        ...Array.from({ length: 50 }, (_, i) => userDraft("u" + i)),
      ];
      const source = createAgentSource({ sessions: [session("a")], timelines: { a: items } });
      renderApp({ source });
      const region = await open();
      const fetches = vi.spyOn(source, "fetchTimeline");
      act(source.disconnect);
      act(() => source.put({ sessions: [needing("a", "approval", T0, {}, request)] }));
      expect(document.querySelector("[data-request-card]")).toBeTruthy();
      expect(fetches).not.toHaveBeenCalled();
      act(() => source.reconnect());
      expect(fetches).toHaveBeenCalledExactlyOnceWith("a", 2);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).getByRole("button", { name: /^Show request:/ })).toBeTruthy();
    });

    test("scrolling offline waits for the connection before fetching earlier messages", async () => {
      const items = Array.from({ length: 51 }, (_, index) => userDraft("u" + index));
      const source = createAgentSource({ sessions: [session("a")], timelines: { a: items } });
      renderApp({ source });
      const region = await open();
      const fetches = vi.spyOn(source, "fetchTimeline");
      act(source.disconnect);
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      expect(fetches).not.toHaveBeenCalled();
      act(() => source.reconnect());
      expect(fetches).toHaveBeenCalledExactlyOnceWith("a", 2);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(articles(region)).toHaveLength(51);
    });

    test("scrolling down from a Find result loads the following page without closing Find", async () => {
      const { fetches } = longSetUp(160);
      const region = await open();
      fireEvent.keyDown(region, { key: "f", ctrlKey: true });
      await searchFor("u53");
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      vi.spyOn(region, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 5000, 600, 500));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(region.querySelector("[data-current-match]")?.textContent).toBe("u53");
      expect(region.textContent).not.toContain("u54");
      region.scrollTop = 4500;
      fireEvent.scroll(region);
      expect(fetches).toHaveBeenCalledWith("a", 104);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(region.textContent).toContain("u54");
      expect(findField().value).toBe("u53");
    });

    test("scrolling loads older history while the Find field is empty", async () => {
      const { fetches } = longSetUp(70);
      const region = await open();
      fireEvent.keyDown(region, { key: "f", ctrlKey: true });
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(fetches).toHaveBeenCalledWith("a", 21);
      expect(articles(region)).toHaveLength(70);
      expect(findField().value).toBe("");
    });

    test("a failed page waits for a new scroll attempt near the top", async () => {
      const { fetches } = longSetUp(51);
      const region = await open();
      fetches.mockClear().mockRejectedValueOnce(new Error("Disconnected"));
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      const scroll = () => {
        fireEvent.wheel(region, { deltaY: -100 });
        fireEvent.scroll(region);
      };
      scroll();
      await nextFrame();
      expect(fetches).toHaveBeenCalledTimes(1);
      fireEvent.wheel(region, { deltaY: -100 });
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(fetches).toHaveBeenCalledTimes(2);
      expect(articles(region)).toHaveLength(51);
    });

    test("near the top, fetches the page before the oldest item, one at a time, until none is older", async () => {
      const { fetches } = longSetUp(120);
      const region = await open();
      expect(articles(region)).toHaveLength(50);
      const opened = fetches.mock.calls.length;

      // jsdom has no layout: every item sits at the top of the view, so the oldest is near it.
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      expect(fetches.mock.calls.slice(opened)).toEqual([["a", 71]]);
      expect(screen.getByText("Loading earlier messages")).toBeTruthy();
      fireEvent.scroll(region);
      fireEvent.scroll(region);
      expect(fetches).toHaveBeenCalledTimes(opened + 1);

      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(articles(region)).toHaveLength(100);
      expect(messageText(articles(region)[0]!)).toBe("u21");
      expect(fetches.mock.calls.at(-1)).toEqual(["a", 21]);

      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(articles(region)).toHaveLength(120);
      expect(screen.queryByText("Loading earlier messages")).toBeNull();
      const loaded = fetches.mock.calls.length;
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(fetches).toHaveBeenCalledTimes(loaded);
    });
  });

  test("the page before is fetched several screens ahead of a reader who scrolls up, and not while following", async () => {
    const screen = 500;
    const { source } = setUp({
      items: Array.from({ length: 120 }, (_, index) => userDraft(`u${index + 1}`)),
    });
    let above = 6 * screen;
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect");
    onTestFinished(() => rect.mockRestore());
    rect.mockImplementation(function (this: Element) {
      return new DOMRect(0, this.hasAttribute("data-seq") ? -above : 0, 100, screen);
    });
    const height = vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(screen);
    onTestFinished(() => height.mockRestore());
    const fetches = vi.spyOn(source, "fetchTimeline");
    const region = await open();
    fakeScroll(region, { scrollHeight: 5000, clientHeight: screen });
    await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
    fetches.mockClear();
    above = 4 * screen;
    region.scrollTop = 4500;
    fireEvent.scroll(region);
    expect(fetches).not.toHaveBeenCalled();
    above = 6 * screen;
    fireEvent.wheel(region, { deltaY: -100 });
    region.scrollTop = 4000;
    fireEvent.scroll(region);
    expect(fetches).not.toHaveBeenCalled();
    above = 4 * screen;
    region.scrollTop = 3500;
    fireEvent.scroll(region);
    expect(fetches).toHaveBeenCalledExactlyOnceWith("a", 71);
  });

  describe("times of messages", () => {
    test("follow the day when it changes while the view is open", async () => {
      vi.setSystemTime(new Date(2026, 2, 18, 23, 50));
      const { source } = setUp({
        items: [
          userDraft("u1", "Late", new Date(2026, 2, 18, 23, 30).getTime()),
          agentDraft("a1", "Before midnight", { time: new Date(2026, 2, 18, 23, 40).getTime() }),
        ],
      });
      const region = await open();
      expect(times(region)).toEqual(["23:30", "23:40"]);
      await act(() => vi.advanceTimersByTimeAsync(11 * minute));
      expect(times(region)).toEqual(["18 Mar 23:30", "18 Mar 23:40"]);
      await act(() => vi.advanceTimersByTimeAsync(9 * minute));
      source.write(
        "a",
        agentDraft("a2", "After midnight", { author: "Codex", model: null, time: Date.now() }),
      );
      await nextFrame();
      expect(times(region)).toEqual(["18 Mar 23:30", "00:10"]);
    });
  });

  /**
  A small layout for jsdom, which has none: the rows of the column stack from the top, an item
  100px high and any other row 20px.
*/
  function fakeLayout(region: HTMLElement, clientHeight: number) {
    const column = () => region.firstElementChild!;
    const height = (element: Element) => (element.hasAttribute("data-seq") ? 100 : 20);
    const tops = () => {
      const found = new Map<Element, number>();
      let y = 0;
      for (const row of rowsOf(column())) {
        found.set(row, y);
        y += height(row);
      }
      return { found, total: y };
    };
    let top = 0;
    Object.defineProperties(region, {
      scrollHeight: { configurable: true, get: () => Math.max(tops().total, clientHeight) },
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, region.scrollHeight - clientHeight));
        },
      },
    });
    const rect = (y: number, h: number) =>
      ({ top: y, bottom: y + h, left: 0, right: 0, x: 0, y, width: 0, height: h }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this === region) return rect(0, clientHeight);
      const { found } = tops();
      if (this.hasAttribute("data-rows")) {
        const from = found.get(this.firstElementChild!)!;
        const last = this.lastElementChild!;
        return rect(from - top, found.get(last)! + height(last) - from);
      }
      if (found.has(this)) return rect(found.get(this)! - top, height(this));
      if (this.hasAttribute("data-body")) {
        const entry = this.closest("[data-seq]")!;
        return rect(found.get(entry)! - top, 100);
      }
      return rect(0, 0);
    });
  }

  describe("keeping what the user reads in place", () => {
    test.each([
      ["", 0],
      [" while the view scrolls", 150],
    ])(
      "an agent message keeps its text in place when the page before it loads%s",
      async (_, scrolled) => {
        const items = [
          userDraft("u0"),
          ...Array.from({ length: 59 }, (_, index) =>
            agentDraft(`a${index + 1}`, `Reply ${index + 1}`, { author: "Codex", model: null }),
          ),
        ];
        setUp({ items });
        const region = await open();
        expect(articles(region)).toHaveLength(50);
        fakeLayout(region, 500);
        region.scrollTop = 4000;
        fireEvent.scroll(region);
        fireEvent.wheel(region, { deltaY: -100 });
        region.scrollTop = scrolled;
        fireEvent.scroll(region);
        region.scrollTop = 0;
        const oldest = region.querySelector<HTMLElement>('[data-seq="11"]')!;
        expect(screen.getByText("Loading earlier messages")).toBeTruthy();
        const body = oldest.querySelector<HTMLElement>("[data-body]")!;
        const before = body.getBoundingClientRect().top;

        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        expect(articles(region)).toHaveLength(60);
        expect(body.getBoundingClientRect().top).toBe(before);
      },
    );
  });

  describe("the way back to the own message", () => {
    const button = () => screen.queryByRole("button", { name: "Your message" });
    const replies = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => agentDraft(`a${from + index}`, "Reply"));
    const scrollTo = (region: HTMLElement, top: number) => {
      fireEvent.wheel(region, { deltaY: top - region.scrollTop });
      region.scrollTop = top;
      fireEvent.scroll(region);
    };

    test("shows while no own message is in view, and leads to the one that is next above", async () => {
      setUp({ items: [userDraft("u1"), ...replies(1, 9), userDraft("u2"), ...replies(10, 9)] });
      const region = await open();
      fakeLayout(region, 500);
      fireEvent.scroll(region);
      scrollTo(region, 1500);
      act(() => button()!.click());
      expect(region.scrollTop).toBe(952);
      expect(button()).toBeNull();
      scrollTo(region, 510);
      expect(button()).toBeNull();
      scrollTo(region, 500);
      act(() => button()!.click());
      expect(region.scrollTop).toBe(0);
      expect(button()).toBeNull();
    });

    test("lines that are not drawn do not hide a message in view", async () => {
      setUp({ items: [userDraft("u1"), ...replies(1, 2)] });
      const region = await open();
      fakeLayout(region, 500);
      for (const row of region.querySelectorAll("[data-seq]")) {
        const hidden = document.createElement("div");
        hidden.getBoundingClientRect = () => new DOMRect();
        row.after(hidden);
      }
      fireEvent.scroll(region);
      expect(button()).toBeNull();
    });

    test("loads past an automatic continuation to reach the question in one click", async () => {
      setUp({
        items: [
          userDraft("u1"),
          ...replies(1, 48),
          { id: "auto", kind: "user", text: "Continue", time: T0, automatic: "limit-reset" },
          ...replies(49, 70),
        ],
      });
      const region = await open();
      fakeLayout(region, 500);
      region.scrollTop = 4500;
      fireEvent.scroll(region);
      expect(articles(region)).toHaveLength(50);
      act(() => button()!.click());
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(articles(region)).toHaveLength(120);
      expect(region.scrollTop).toBe(0);
    });

    test("shows yesterday's question to the coordinator in one click", async () => {
      const chat = session("a");
      const source = createMockSource({
        projects: [],
        sessions: [chat],
        timelines: {
          a: [
            userDraft("u1", "Question", T0 - 24 * 60 * minute),
            {
              id: "auto",
              kind: "user",
              text: "Continue",
              time: T0 - 10 * minute,
              automatic: "limit-reset",
            },
            ...replies(1, 49),
          ],
        },
      });
      render(
        <SourceProvider source={source}>
          <Timeline session={chat} foldsEarlier />
        </SourceProvider>,
      );
      await act(async () => Promise.resolve());
      const region = screen.getByRole("region", { name: "Conversation" });
      fakeLayout(region, 500);
      region.scrollTop = 4500;
      fireEvent.scroll(region);
      expect(articles(region)).toHaveLength(50);
      act(() => button()!.click());
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(within(region).getByText("Question")).toBeTruthy();
      expect(region.scrollTop).toBe(0);
    });

    test("is not there for messages that no person wrote", async () => {
      setUp({
        items: [
          { id: "u1", kind: "user", text: "Run", time: T0, automatic: "schedule" },
          {
            id: "news",
            kind: "user",
            text: "Update",
            time: T0,
            news: { reported: 1, merged: 0, decided: 0 },
          },
          ...replies(1, 19),
        ],
      });
      const region = await open();
      fakeLayout(region, 500);
      scrollTo(region, 1000);
      expect(button()).toBeNull();
    });
  });

  describe("the resize observer", () => {
    test('watches the column that appears when an empty session gets its first item, and shows "Jump to latest" only while the end is out of view', async () => {
      const observed: Element[] = [];
      let notify = () => {};
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            notify = callback;
          }
          observe(element: Element) {
            observed.push(element);
          }
          disconnect() {
            observed.length = 0;
          }
        },
      );
      const { source } = setUp();
      const region = await open();
      expect(screen.getByText("No messages yet")).toBeTruthy();
      source.write("a", userDraft("u1"));
      await nextFrame();
      const column = region.firstElementChild!;
      expect(observed).toContain(column);

      const sizes = { scrollHeight: 1000, clientHeight: 400 };
      fakeScroll(region, sizes);
      sizes.scrollHeight = 1300;
      act(() => notify());
      expect(region.scrollTop).toBe(900);

      fireEvent.wheel(region, { deltaY: -100 });
      region.scrollTop = 600;
      fireEvent.scroll(region);
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
      sizes.clientHeight = 700;
      act(() => notify());
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
      sizes.clientHeight = 400;
      act(() => notify());
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    });
  });

  describe("tool calls in the timeline", () => {
    const firstQuestion = (text: string) => ({
      ...userDraft("u1", text),
      turn: { model: null, effort: null },
    });
    const continuation = (id: string, text: string, time?: number) =>
      ({ ...userDraft(id, text, time), continuesTurn: true }) as const;

    function toolDraft(
      id: string,
      tool: Tool,
      status: ToolStatus = "done",
      duration: number | null = 400,
    ): ItemDraft {
      return { id, kind: "tool", tool, status, duration, time: T0 };
    }
    const command = (
      line: string,
      output: string | null = null,
      exitCode: number | null = 0,
    ): Tool => ({
      kind: "command",
      command: line,
      output,
      exitCode,
    });
    const edit: Tool = {
      kind: "edit",
      changes: [
        {
          change: "modified",
          path: "src/a.ts",
          binary: false,
          hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "const a = 1;" }] }],
        },
      ],
    };
    const itemName = (item: HTMLElement) =>
      item.getAttribute("aria-label") ??
      item
        .querySelector('button[aria-label]:not([aria-label$=" in Changes"])')
        ?.getAttribute("aria-label") ??
      item.querySelector(".sr-only")?.textContent ??
      item.querySelector("button")!.textContent;
    const toolLine = (region: HTMLElement, name: string) =>
      articles(region).find((item) => itemName(item) === name)!;

    test.each([0, 50])("Minimal separates answers with %i earlier commands", async (earlier) => {
      setUp({
        sessions: [session("a", { created: T0 })],
        items: [
          userDraft("u1", "Find the title", 0),
          ...Array.from({ length: earlier }, (_, i) => toolDraft(`p${i}`, command(`read ${i}`))),
          toolDraft("c1", command("read title")),
          agentDraft("a1", "Crossing the river"),
          userDraft("u2", "Find the author", 0),
          toolDraft("c2", command("read author")),
          agentDraft("a2", "Robin"),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const region = await open();
      const chat = within(region);
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      expect(chat.queryByText("Find the title") === null).toBe(earlier > 0);
      expect(chat.getByText("Crossing the river")).toBeTruthy();
      expect(chat.getByText("Robin")).toBeTruthy();
      const controls = chat.getAllByRole("button", { name: "Show steps" });
      expect(controls).toHaveLength(2);
      fireEvent.click(controls[1]!);
      expect(chat.getByRole("button", { name: "Ran read author, done" })).toBeTruthy();
      expect(chat.queryByRole("button", { name: "Ran read title, done" })).toBeNull();
      expect(controls[0]!.getAttribute("aria-expanded")).toBe("false");
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(chat.getByText("Find the title")).toBeTruthy();
      expect(chat.getByText("Crossing the river")).toBeTruthy();
      expect(chat.getByRole("button", { name: "Ran read author, done" })).toBeTruthy();
      expect(chat.queryByRole("button", { name: "Ran read title, done" })).toBeNull();
      expect(chat.getByRole("button", { name: "Show steps" })).toBeTruthy();
    });

    test("Minimal keeps both parts of a reply together when opening its steps", async () => {
      setUp({
        items: [
          userDraft("u1"),
          toolDraft("c1", command("read report")),
          agentDraft("start", "The river is wide."),
          agentDraft("end", "The bridge is open."),
          userDraft("u2"),
          agentDraft("next", "Take the bridge."),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const region = await open();
      const chat = within(region);
      const parts = [...region.querySelectorAll("[data-answer]")];
      expect(parts.map((part) => part.getAttribute("data-item"))).toEqual(["start", "end", "next"]);
      expect(parts.map((part) => !!part.querySelector("[data-meta]"))).toEqual([false, true, true]);
      fireEvent.click(chat.getByRole("button", { name: "Show steps" }));
      const commandLine = chat.getByRole("button", { name: "Ran read report, done" });
      expect(commandLine.compareDocumentPosition(chat.getByText("The river is wide."))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(chat.getByText("The bridge is open.")).toBeTruthy();
    });

    test("Minimal finds a correction even when an earlier failed command appears below it", async () => {
      const { source } = setUp({
        items: [
          firstQuestion("Count the rows"),
          toolDraft("c1", command("count rows", "Missing file", 2)),
          continuation("correction", "Use the second file"),
          agentDraft("a1", "Twelve rows"),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const region = await open();
      expect(
        within(region).getByRole("button", { name: "Ran count rows, failed, Exit 2" }),
      ).toBeTruthy();
      act(() => openSessionAt(source, session("a"), 3));
      expect(region.querySelector("[data-target]")?.textContent).toContain("Use the second file");
    });

    test.each([
      ["unmarked question", "Count the rows"],
      ["first of two unmarked questions", "Count the rows"],
      ["opening question", "Count the rows"],
      ["omission notice", "Earlier messages were left out."],
    ])(
      "Minimal keeps an imported correction with both commands as the %s loads",
      async (start, text) => {
        const later = start === "opening question" || start === "omission notice";
        const unmarkedNext = start === "first of two unmarked questions";
        const items: ItemDraft[] = [
          start === "omission notice"
            ? { id: "omitted", kind: "notice", text, time: 0 }
            : later
              ? firstQuestion(text)
              : userDraft("u1", text, 0),
          ...Array.from({ length: 50 }, (_, i) => toolDraft(`p${i}`, command(`read ${i}`))),
          toolDraft("c1", command("count rows")),
          agentDraft("progress", "Checking the total."),
          continuation("correction", "Skip the header", 0),
          toolDraft("c2", command("count data")),
          agentDraft("a1", "Twelve rows"),
        ];
        if (unmarkedNext)
          items.push(userDraft("u2", "How many columns?", 0), agentDraft("a2", "Three"));
        if (later)
          items.push(
            {
              id: "u2",
              kind: "user",
              text: "How many columns?",
              turn: { model: null, effort: null },
              time: 0,
            },
            toolDraft("c3", command("count columns")),
            agentDraft("a2", "Three columns"),
          );
        setUp({ sessions: [session("a", { created: T0 })], items });
        act(() => writeSavedSetting("reader.mode", "Minimal"));
        const region = await open();
        const chat = within(region);
        fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
        expect(chat.queryByText(text)).toBeNull();
        expect(chat.getByText("Skip the header")).toBeTruthy();
        expect(chat.queryByText("Checking the total.")).toBeNull();
        expect(chat.getByText("Twelve rows")).toBeTruthy();
        expect(chat.queryByText("Three") !== null).toBe(unmarkedNext);
        expect(chat.queryByText("Three columns") !== null).toBe(later);
        const controls = chat.getAllByRole("button", { name: "Show steps" });
        expect(controls).toHaveLength(later ? 2 : 1);
        fireEvent.click(controls[0]!);
        expect(chat.getByRole("button", { name: "Ran count rows, done" })).toBeTruthy();
        expect(chat.getByRole("button", { name: "Ran count data, done" })).toBeTruthy();
        expect(chat.queryByRole("button", { name: "Ran count columns, done" })).toBeNull();
        fireEvent.wheel(region, { deltaY: -100 });
        fireEvent.scroll(region);
        await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
        expect(chat.getByText(text)).toBeTruthy();
        expect(chat.queryByText("Checking the total.")).toBeNull();
        expect(chat.getByText("Twelve rows")).toBeTruthy();
        expect(chat.queryByText("Three") !== null).toBe(unmarkedNext);
        expect(chat.getByText("Ran 52 commands")).toBeTruthy();
        expect(chat.queryByRole("button", { name: "Ran count columns, done" })).toBeNull();
        fireEvent.click(chat.getByRole("button", { name: "Hide steps" }));
        expect(chat.getAllByRole("button", { name: "Show steps" })).toHaveLength(later ? 2 : 1);
      },
    );

    test("Minimal keeps a failed command and opens the finished turn across updates in one click", async () => {
      setUp({
        items: [
          firstQuestion("Check the totals"),
          toolDraft("c1", command("count rows", "12")),
          agentDraft("a1", "Checking the columns"),
          { id: "th", kind: "thinking", text: "Compare both totals", streaming: false, time: T0 },
          toolDraft("c2", command("count columns", "3")),
          toolDraft("c3", command("compare", "Totals differ", 2)),
          agentDraft("a2", "Trying again"),
          continuation("steer", "Include the last column"),
          toolDraft("c4", command("compare", "Equal")),
          toolDraft("c5", command("report", "Ready")),
          agentDraft("a3", "The totals match now"),
          {
            kind: "user",
            id: "u2",
            text: "> Checking\n\nWhich ones?",
            turn: { model: null, effort: null },
            time: T0,
            quotes: [{ item: "a1", seq: 3, start: 0, end: 8 }],
          },
          agentDraft("a4", "All three"),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const region = await open();
      const chat = within(region);
      const show = chat.getByRole("button", { name: "Show steps" });
      expect(chat.getByText("The totals match now")).toBeTruthy();
      expect(chat.getByText("Include the last column")).toBeTruthy();
      expect(chat.queryByText("Checking the columns")).toBeNull();
      expect(chat.queryByText("Trying again")).toBeNull();
      expect(chat.queryByText("Compare both totals")).toBeNull();
      expect(chat.getByText("Ran a command")).toBeTruthy();
      expect(chat.getByText("1 failed").classList.contains("text-error")).toBe(true);
      const commands = () => chat.getAllByRole("button", { name: /^Ran / });
      expect(commands().map((button) => button.getAttribute("aria-label"))).toEqual([
        "Ran compare, failed, Exit 2",
      ]);
      fireEvent.click(show);
      expect(chat.getByText("Ran 5 commands")).toBeTruthy();
      expect(chat.getByText("1 failed")).toBeTruthy();
      expect(chat.getByText("Compare both totals")).toBeTruthy();
      expect(commands().map((button) => button.getAttribute("aria-label"))).toEqual([
        "Ran count rows, done",
        "Ran count columns, done",
        "Ran compare, failed, Exit 2",
        "Ran compare, done",
        "Ran report, done",
      ]);
      fireEvent.click(commands()[0]!);
      expect(chat.getByText("12")).toBeTruthy();
      fireEvent.click(chat.getByRole("button", { name: "Hide steps" }));
      expect(commands()).toHaveLength(1);
      fireEvent.click(chat.getByTitle("Go to answer"));
      expect(region.querySelector("[data-target]")?.textContent).toContain("Checking the columns");
      expect(chat.getByRole("button", { name: "Show steps" }).getAttribute("aria-expanded")).toBe(
        "false",
      );
    });

    test("Minimal keeps each turn separate and accepts Enter and Space even without a final answer", async () => {
      restoreRealTimers();
      const user = userEvent.setup();
      setUp({
        items: [
          userDraft("u1"),
          toolDraft("e1", edit),
          agentDraft("a1", "Saved"),
          { id: "notice", kind: "notice", text: "Scheduled run", startsTurn: true, time: T0 },
          toolDraft("c1", command("prepare")),
          agentDraft("a2", "Looking up the report"),
          toolDraft("c2", command("check report", "Missing", null), "failed"),
          { id: "end", kind: "turn-end", outcome: "stopped", time: T0 },
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const chat = within(await open());
      const buttons = chat.getAllByRole("button", { name: "Show steps" });
      expect(buttons).toHaveLength(2);
      expect(chat.getByText("Saved")).toBeTruthy();
      expect(chat.queryByText("Looking up the report")).toBeNull();
      expect(chat.getByRole("button", { name: "Ran check report, failed" })).toBeTruthy();
      buttons[1]!.focus();
      await user.keyboard("{Enter}");
      expect(chat.getByRole("button", { name: "Ran prepare, done" })).toBeTruthy();
      expect(buttons[0]!.getAttribute("aria-expanded")).toBe("false");
      expect(chat.queryByText("a.ts")).toBeNull();
      await user.keyboard(" ");
      expect(chat.queryByRole("button", { name: "Ran prepare, done" })).toBeNull();
      expect(buttons[1]!.getAttribute("aria-expanded")).toBe("false");
    });

    test.each([0, 2])(
      "Minimal keeps the steps control at the top with exit code %i",
      async (exit) => {
        setUp({
          items: [
            userDraft("u1"),
            ...Array.from({ length: 10 }, (_, i) => toolDraft(`c${i}`, command(`collect ${i}`))),
            toolDraft("last", command("report", "Output", exit)),
            agentDraft("a1", "Report ready"),
          ],
        });
        act(() => writeSavedSetting("reader.mode", "Minimal"));
        const region = await open();
        const chat = within(region);
        fakeLayout(region, 100);
        const show = chat.getByRole("button", { name: "Show steps" });
        const row = [...rowsOf(region.firstElementChild!)].find((entry) => entry.contains(show))!;
        region.scrollTop = region.scrollHeight;
        fireEvent.scroll(region);
        fireEvent.wheel(region, { deltaY: -100 });
        region.scrollTop += row.getBoundingClientRect().top;
        fireEvent.scroll(region);
        expect(row.getBoundingClientRect().top).toBe(0);
        const before = region.scrollTop;
        fireEvent.click(show);
        const hide = chat.getByRole("button", { name: "Hide steps" });
        expect(row.contains(hide)).toBe(true);
        expect(row.getBoundingClientRect().top).toBe(0);
        expect(chat.getByText("collect 0")).toBeTruthy();
        fireEvent.click(hide);
        expect(region.scrollTop).toBe(before);
        expect(row.getBoundingClientRect().top).toBe(0);
      },
    );

    test("Minimal updates an inspected turn as steps finish and new work arrives", async () => {
      const { source } = setUp({
        sessions: [session("a", { state: "working" })],
        items: [
          firstQuestion("Collect rows"),
          toolDraft("c1", command("collect", "", null), "running"),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const chat = within(await open());
      fireEvent.click(chat.getByRole("button", { name: "Show steps" }));
      expect(chat.getByRole("button", { name: "Running collect, running" })).toBeTruthy();
      act(() => {
        source.write("a", toolDraft("c1", command("collect", "Collected")));
        source.write("a", agentDraft("a1", "Preparing the report"));
        source.write("a", continuation("steer", "Include all the rows"));
      });
      await nextFrame();
      expect(chat.getByText("Include all the rows")).toBeTruthy();
      expect(chat.queryByText("Preparing the report")).toBeNull();
      act(() => {
        source.write("a", toolDraft("c2", command("report", "Ready")));
        source.write("a", agentDraft("a2", "Finished"));
        source.put({ sessions: [session("a", { state: "done" })] });
      });
      await nextFrame();
      expect(chat.getByText("Finished")).toBeTruthy();
      expect(chat.queryByText("Preparing the report")).toBeNull();
      expect(chat.queryByRole("button", { name: "Show steps" })).toBeNull();
      expect(chat.getByText("Collected")).toBeTruthy();
      expect(chat.getByRole("button", { name: "Ran report, done" })).toBeTruthy();
      expect(chat.getByRole("button", { name: "Hide steps" })).toBeTruthy();
    });

    test("Minimal keeps the same work open when earlier calls arrive and reports failed reads", async () => {
      const path = "report.txt";
      const read: Tool = { kind: "read", path, lines: null };
      setUp({
        items: [
          firstQuestion("Read the report"),
          ...Array.from({ length: 55 }, (_, i) => toolDraft(`c${i}`, command(`count ${i}`))),
          agentDraft("progress", "Reading the report"),
          continuation("steer", "Include the summary"),
          toolDraft("missing", read, "failed"),
          toolDraft("found", read),
          agentDraft("a1", "Report ready"),
          {
            id: "u2",
            kind: "user",
            text: "Any changes?",
            turn: { model: null, effort: null },
            time: T0,
          },
          { id: "empty", kind: "thinking", text: "", streaming: false, time: T0 },
          { id: "blank", kind: "thinking", text: " \n ", streaming: false, time: T0 },
          agentDraft("a2", "No changes"),
        ],
      });
      act(() => writeSavedSetting("reader.mode", "Minimal"));
      const region = await open();
      const chat = within(region);
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      expect(chat.getByText("Include the summary")).toBeTruthy();
      expect(chat.queryByText("Reading the report")).toBeNull();
      expect(chat.getByText("1 step failed")).toBeTruthy();
      expect(chat.getByRole("button", { name: /Read report\.txt failed/ })).toBeTruthy();
      fireEvent.click(chat.getByRole("button", { name: "Show steps" }));
      expect(chat.queryByText("count 0")).toBeNull();
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(chat.getByRole("button", { name: "Hide steps" })).toBeTruthy();
      expect(chat.getByText("Ran 55 commands, read a file")).toBeTruthy();
      expect(chat.getByText("count 0")).toBeTruthy();
      expect(chat.getByText("1 failed")).toBeTruthy();
      expect(chat.queryByText("Reading the report")).toBeNull();
    });

    test("show as lines at their place, in one line that opens, with the changes after the answer", async () => {
      setUp({
        items: [
          userDraft("u1", "Go"),
          toolDraft("r1", { kind: "read", path: "src/a.ts", lines: null }),
          toolDraft("e1", edit),
          agentDraft("a1", "Done"),
        ],
      });
      const region = await open();
      expect(articles(region).map(itemName)).toEqual(["You", "Claude Code", "1 file changed+1"]);
      const work = within(region).getByRole("button", { name: "Read a file, edited a file" });
      expect(work.getAttribute("aria-expanded")).toBe("false");
      act(() => work.click());
      expect(articles(region).map(itemName)).toEqual([
        "You",
        "Read",
        "Edit",
        "Claude Code",
        "1 file changed+1",
      ]);
    });

    test("a failed step shows while the work is closed, until a later try of it passes", async () => {
      const { source } = setUp({
        items: [
          userDraft("u1"),
          toolDraft("c1", command("pnpm test", "bad", 1), "failed"),
          toolDraft("e1", edit),
        ],
      });
      const region = await open();
      const failed = () => within(region).queryByRole("button", { name: /pnpm test, failed/ });
      expect(failed()!.getAttribute("aria-expanded")).toBe("false");
      expect(within(region).queryByRole("button", { name: /^Edit/ })).toBeNull();
      act(() => void source.write("a", toolDraft("c2", command("pnpm test", "ok"))));
      await nextFrame();
      expect(failed()).toBeNull();
    });

    test("the line of the work shows the time of the turn, and that of a step from 10 seconds on", async () => {
      vi.useFakeTimers({ now: T0 });
      const at = Date.now();
      setUp({
        items: [
          userDraft("u1", "Go", at - 300_000),
          { ...toolDraft("c1", command("pnpm build", null), "running"), time: at - 6_000 },
        ],
        sessions: [session("a", { state: "working", workingSince: at - 300_000 })],
      });
      const region = await open();
      expect(within(region).queryByText("pnpm build")).toBeNull();
      const line = () => screen.getByRole("button", { name: "Running pnpm build" });
      expect(line().textContent).toContain("5m 00s");
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(line().textContent).toMatch(/build1[01]s$/);
    });

    test("work that was opened stays open when earlier steps join it", async () => {
      const steps = Array.from({ length: 60 }, (_, index) =>
        toolDraft(`c${index}`, command(`step ${index}`, "ok")),
      );
      setUp({ items: steps });
      const region = await open();
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      openWork(region);
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      const work = within(region).getByRole("button", { name: "Ran 60 commands" });
      expect(work.getAttribute("aria-expanded")).toBe("true");
      expect(toolLine(region, "Ran step 0, done")).toBeTruthy();
    });

    test("the time and buttons stand under an own message and the last part of an answer, on hover and keyboard focus", async () => {
      setUp({
        items: [
          userDraft("u1"),
          agentDraft("a1", "One"),
          agentDraft("a2", "Two"),
          userDraft("u2"),
          agentDraft("a3", "Three"),
        ],
      });
      const region = await open();
      const under = articles(region).map(
        (message) => message.querySelector("[data-meta]") !== null,
      );
      expect(under).toEqual([true, false, true, true, true]);
      const hides = [...region.querySelectorAll("[data-meta]")].map((meta) =>
        meta.className.includes("opacity-0"),
      );
      expect(hides).toEqual([true, true, true, true]);
    });

    test("only the message under the pointer or with the focus shows its time and buttons", async () => {
      setUp({
        items: [userDraft("u1"), agentDraft("a1", "One"), agentDraft("a2", "Two"), userDraft("u2")],
      });
      const region = await open();
      const lines = [...region.querySelectorAll("[data-meta]")];
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        const own = line.closest("article")!;
        const groups: Element[] = [];
        for (let around = line.parentElement; around; around = around.parentElement)
          if (around.classList.contains("group/message")) groups.push(around);
        expect(groups).toEqual([own]);
        expect(own.querySelectorAll("[data-meta]")).toHaveLength(1);
        const conditions = [...line.classList].filter((name) => /^group-(hover|has)/.test(name));
        expect(conditions).toHaveLength(2);
        for (const condition of conditions) expect(condition).toMatch(/\/message:opacity-100$/);
      }
    });

    test("an answer has no buttons while the agent still works on it", async () => {
      setUp({
        items: [userDraft("u1"), agentDraft("a1", "One")],
        sessions: [session("a", { state: "working" })],
      });
      const region = await open();
      expect(region.querySelectorAll("[data-meta]")).toHaveLength(1);
    });

    test("a limit that stopped a turn keeps what the agent said closed", async () => {
      setUp({
        items: [
          userDraft("u1"),
          {
            id: "t1",
            kind: "turn-end",
            outcome: "failed",
            error: "Weekly limit reached",
            limit: { resetsAt: null },
            time: T0,
          },
        ],
      });
      const region = await open();
      const line = within(region).getByRole("button", { name: "Details" });
      expect(within(region).queryByText("Weekly limit reached")).toBeNull();
      act(() => line.click());
      expect(within(region).getByText("Weekly limit reached")).toBeTruthy();
    });

    test("a running command stays available while reading an old result", async () => {
      const working = session("a", { state: "working" });
      const { source } = setUp({
        sessions: [working],
        items: [
          ...Array.from({ length: 150 }, (_, i) => userDraft("u" + i)),
          toolDraft("c", command("pnpm build"), "running", null),
        ],
      });
      const region = await open();
      const running = () => screen.queryByRole("button", { name: "Running pnpm build" });
      expect(running()).toBeTruthy();
      act(() => openSessionAt(source, working, 1));
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(region.querySelector("[data-target]")?.textContent).toContain("u0");
      expect(within(region).queryByText("u75")).toBeNull();
      expect(running()).toBeTruthy();
    });

    test("the activity panel stays closed on the next turn", async () => {
      const working = session("a", { state: "working" });
      const { source } = setUp({
        sessions: [working],
        items: [toolDraft("c", command("pnpm build"), "running", null)],
      });
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Running pnpm build" }));
      expect(screen.getByRole("dialog", { name: "Running in the background" })).toBeTruthy();
      act(() => {
        source.write("a", toolDraft("c", command("pnpm build")));
        source.put({ sessions: [session("a", { state: "done" })] });
      });
      await nextFrame();
      act(() => source.put({ sessions: [working] }));
      expect(screen.queryByRole("dialog", { name: "Running in the background" })).toBeNull();
      expect(screen.queryByText("No running steps")).toBeNull();
    });

    test("only the activity line gives the current limit and reset time", async () => {
      const resetsAt = Date.now() + 3600000;
      setUp({
        sessions: [session("a", { state: "error" })],
        items: [
          userDraft("u"),
          {
            kind: "turn-end",
            id: "end",
            time: T0,
            outcome: "failed",
            error: "Exceeded",
            limit: { resetsAt },
          },
        ],
      });
      const region = await open();
      expect(document.querySelector("[data-activity]")?.textContent).toMatch(
        /Usage limit reached · .*\d\d:\d\d/,
      );
      expect(region.textContent).not.toContain("usage limit");
      expect(within(region).getByRole("button", { name: "Try again" })).toBeTruthy();
    });

    test("a running command from a script grows its output, then shows done", async () => {
      const script: Script = {
        session: "a",
        steps: [
          {
            delay: 100,
            add: {
              id: "c1",
              kind: "tool",
              tool: command("pnpm build", ""),
              status: "running",
              duration: null,
            },
          },
          { delay: 100, append: { id: "c1", text: "one\n" } },
          { delay: 100, append: { id: "c1", text: "two\n" } },
          { delay: 100, tool: { id: "c1", status: "done", exitCode: 0 } },
          {
            delay: 100,
            add: { id: "e1", kind: "tool", tool: edit, status: "running", duration: null },
          },
          { delay: 500, tool: { id: "e1", status: "done" } },
        ],
      };
      setUp({ sessions: [session("a", { state: "working" })], scripts: [script] });
      const region = await open();
      await act(() => vi.advanceTimersByTimeAsync(116));
      const work = screen.getByRole("button", { name: "Running pnpm build" });
      act(() => work.click());
      const panel = screen.getByRole("dialog", { name: "Running in the background" });
      expect(toolLine(panel, "Running pnpm build, running")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(100));
      const output = () => panel.querySelector("[data-output]")!.textContent;
      expect(output()).toBe("one");
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(output()).toBe("one\ntwo");
      await act(() => vi.advanceTimersByTimeAsync(100));
      const done = within(region).getByRole("button", { name: "Ran pnpm build, done" });
      expect(done.getAttribute("aria-expanded")).toBe("true");
      expect(done.querySelector("[data-status]")!.getAttribute("data-status")).toBe("done");

      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.getByRole("button", { name: "Editing a.ts" })).toBe(work);
      const editing = within(panel).getByRole("button", { name: /^Edit ?a.ts/ });
      expect(editing.querySelector("[data-status]")!.getAttribute("data-status")).toBe("running");
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(within(region).getByRole("button", { name: /^Edit ?a.ts/ }).textContent).toBe(
        "Edita.ts src+1",
      );
    });

    test('the live region says "Command failed" once when a command fails while the session is open', async () => {
      const { source } = setUp({
        items: [
          toolDraft("old", command("false", null, 1), "failed"),
          toolDraft("c1", command("pnpm build", ""), "running", null),
        ],
      });
      const region = await open();
      const live = region.parentElement!.querySelector('[aria-live="polite"]')!;
      expect(live.textContent).toBe("");
      act(
        () =>
          void source.write(
            "a",
            toolDraft("c1", command("pnpm build", "x\n", null), "running", null),
          ),
      );
      await nextFrame();
      expect(live.textContent).toBe("");
      act(
        () =>
          void source.write("a", toolDraft("c1", command("pnpm build", "x\n", 2), "failed", 900)),
      );
      await nextFrame();
      expect(live.textContent).toBe("Command failed");
      act(
        () =>
          void source.write(
            "a",
            toolDraft("c1", command("pnpm build", "x\ny\n", 2), "failed", 900),
          ),
      );
      act(
        () =>
          void source.write(
            "a",
            toolDraft("s1", { kind: "fetch", url: "x", output: null }, "failed"),
          ),
      );
      act(() => void source.write("a", toolDraft("c2", command("ls"), "done")));
      await nextFrame();
      expect(live.textContent).toBe("Command failed");
    });

    test("open tool lines stay open while the view stays open, and start closed when it opens again", async () => {
      const items = [
        ...Array.from({ length: 60 }, (_, index) => userDraft(`u${index}`)),
        toolDraft("c1", command("pnpm test", "ok")),
      ];
      const { source } = setUp({ items });
      let region = await open();
      const button = () => within(region).getByRole("button", { name: /pnpm test/ });
      openWork(region);
      expect(button().getAttribute("aria-expanded")).toBe("true");
      act(
        () =>
          void source.write("a", toolDraft("c1", command("pnpm test", "ok\nmore"), "done", 500)),
      );
      act(() => void source.write("a", userDraft("u-new")));
      await nextFrame();
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      fireEvent.wheel(region, { deltaY: -100 });
      fireEvent.scroll(region);
      await act(() => vi.advanceTimersByTimeAsync(olderPageDelay));
      expect(articles(region)).toHaveLength(62);
      expect(button().getAttribute("aria-expanded")).toBe("true");
      expect(region.querySelector("[data-output]")!.textContent).toBe("ok\nmore");

      await act(async () => showView({ kind: "new" }));
      region = await open();
      expect(region.querySelector("[data-output]")).toBeNull();
      expect(region.querySelector("[data-work]")!.getAttribute("aria-expanded")).toBe("false");
    });

    test("opening details when everything fits keeps following, and when it does not, keeps the line in place and stops following", async () => {
      setUp({
        items: [
          userDraft("u1"),
          toolDraft("c1", command("pnpm test", "ok")),
          toolDraft("c2", command("pnpm lint", "ok")),
        ],
      });
      const region = await open();
      openWork(region);
      const sizes = { scrollHeight: 400, clientHeight: 500 };
      fakeScroll(region, sizes);
      act(() =>
        within(region)
          .getByRole("button", { name: /pnpm test/ })
          .click(),
      );
      expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
      sizes.scrollHeight = 1000;
      region.scrollTop = 500;
      const button = within(region).getByRole("button", { name: /pnpm lint/ });
      sizes.scrollHeight = 1300;
      act(() => button.click());
      expect(region.scrollTop).toBe(500);
      expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    });
  });

  describe("in the app with real timers", () => {
    beforeEach(() => {
      restoreRealTimers();
    });

    test("Your messages starts at the latest question after a jump and pages back from there", async () => {
      const { source } = setUp({
        items: Array.from({ length: 200 }, (_, i) => userDraft("u" + (i + 1))),
      });
      const region = await open();
      fakeScroll(region, { scrollHeight: 5000, clientHeight: 500 });
      act(() => openSessionAt(source, session("a"), 1));
      await within(region).findByText("u1");
      expect(within(region).queryByText("u100")).toBeNull();
      const user = userEvent.setup();
      await openMessages(user);
      const popup = within(await screen.findByRole("dialog", { name: "Your messages" }));
      expect(popup.queryByText("u200")).toBeTruthy();
      await user.click(popup.getByText("Show earlier messages"));
      await user.click(popup.getByText("Show earlier messages"));
      await user.click(await popup.findByText("u141", {}, { timeout: 10_000 }));
      await waitFor(() =>
        expect(region.querySelector("[data-target]")?.textContent).toContain("u141"),
      );
    });

    test("a session's changed files show their paths from its project folder or its worktree", async () => {
      const editOf = (path: string): ItemDraft => ({
        id: "e1",
        kind: "tool",
        tool: {
          kind: "edit",
          changes: [
            {
              change: "modified",
              path,
              binary: false,
              hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "x" }] }],
            },
          ],
        },
        status: "done",
        duration: 400,
        time: T0,
      });
      const answer = agentDraft("m1", "Done.", { time: T0 + 1 });
      const worktreeFolder = "/home/dev/.whaleshark/worktrees/w";
      const source = createMockSource({
        projects: [project("p1", "notes", "/work/notes")],
        sessions: [
          session("a", { project: "p1", title: "In the project" }),
          session("w", {
            project: "p1",
            title: "In a worktree",
            worktree: { branch: "ws/topic", state: "ready" },
          }),
        ],
        timelines: {
          a: [editOf("/work/notes/src/notes.js"), answer],
          w: [editOf(worktreeFolder + "/src/notes.js"), answer],
        },
      });
      renderApp({ source });
      const shownPaths = () =>
        [...document.querySelectorAll("[data-column] article bdi")].map((path) => path.textContent);
      act(() => showView({ kind: "session", id: "a" }));
      const changed = async () =>
        fireEvent.click(await screen.findByRole("button", { name: /^1 file changed/ }));
      await changed();
      expect(shownPaths()).toEqual(["src/notes.js"]);
      expect(screen.getByTitle("/work/notes/src/notes.js")).toBeTruthy();
      act(() => showView({ kind: "session", id: "w" }));
      await waitFor(() => expect(shownPaths()).toEqual([]));
      await changed();
      expect(shownPaths()).toEqual(["src/notes.js"]);
      expect(screen.getByTitle(worktreeFolder + "/src/notes.js")).toBeTruthy();
    });

    test("stopping one persistent job leaves the other job and regular shell alone", async () => {
      const source = createMockSource({
        projects: [project("p1")],
        sessions: [session("s1")],
        timelines: { s1: [userDraft("u1")] },
      });
      const terminals = createMockTerminalSource(source, [
        record({ job: "Web", startedBy: "agent" }),
        record({ id: "t2", job: "Server", startedBy: "agent" }),
        record({ id: "t3" }),
      ]);
      renderApp({ source, terminals });
      await openSession("s1");
      expect(screen.queryByRole("button", { name: "Stop Web" })).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "2 running" }));
      fireEvent.click(await screen.findByRole("button", { name: "Stop Web" }));
      await screen.findByRole("button", { name: "Stop Server" });
      expect(screen.queryByRole("button", { name: "Stop Web" })).toBeNull();
      const result = await terminals("local", 0, "s1").list();
      expect(result.ok && result.value.terminals.map((t) => t.id)).toEqual(["t2", "t3"]);
    });

    describe("your messages", () => {
      test("says so when there are none, lists only what the person typed, twenty at a time, and a click goes to one", async () => {
        const drafts: ItemDraft[] = [];
        for (let index = 1; index <= 21; index++) {
          drafts.push(userDraft(`u${index}`, `Question ${index}`, index === 21 ? 0 : undefined));
        }
        drafts.push(agentDraft("a1", "The answer", { model: null }));
        drafts.push({
          id: "auto",
          kind: "user",
          text: "Sent by a schedule",
          automatic: "Nightly",
          time: T0 - minute,
        });
        drafts.push({
          id: "relayed",
          kind: "user",
          text: "Sent from another session",
          from: { session: "b" },
          time: T0 - minute,
        });
        const source = createMockSource({
          projects: [project("p1")],
          sessions: [session("a"), session("b")],
          timelines: { a: drafts },
        });
        const { user } = renderApp({ source });
        await act(async () => showView({ kind: "session", id: "b" }));
        await openMessages(user);
        expect(await screen.findByText("You have not sent a message yet")).toBeTruthy();
        await user.keyboard("{Escape}");
        await act(async () => showView({ kind: "session", id: "a" }));
        const conversation = await screen.findByRole("region", { name: "Conversation" });
        await within(conversation).findByText("The answer");
        await openMessages(user);
        const popup = await screen.findByRole("dialog", { name: "Your messages" });
        const listed = () =>
          within(popup)
            .getAllByRole("listitem")
            .map((item) => item.querySelector("span")?.textContent);
        expect(listed()).toHaveLength(20);
        expect(within(popup).getAllByRole("listitem")[0]?.textContent).toBe("Question 21");
        expect(within(popup).queryByText("Sent by a schedule")).toBeNull();
        expect(within(popup).queryByText("Sent from another session")).toBeNull();
        await user.click(within(popup).getByRole("button", { name: "Show earlier messages" }));
        await waitFor(() => expect(listed()).toHaveLength(21));
        expect(listed().at(-1)).toBe("Question 1");
        expect(within(popup).queryByRole("button", { name: "Show earlier messages" })).toBeNull();
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
        fireEvent.click(within(popup).getByText("Question 3").closest("button")!);
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: "Your messages" })).toBeNull(),
        );
        const target = conversation.querySelector("[data-target]");
        expect(target?.textContent).toContain("Question 3");
        await act(async () => vi.advanceTimersByTime(1000));
        expect(conversation.querySelector("[data-target]")).toBe(target);
        await act(async () => vi.advanceTimersByTime(1000));
        expect(conversation.querySelector("[data-target]")).toBeNull();
      });
    });
  });
});
