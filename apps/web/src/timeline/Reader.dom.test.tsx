import { createMockSource } from "../sessions/mock";
import { createMockTerminalSource } from "../terminals/mock-source";
import { record } from "../terminals/test-data";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { T0 } from "../test/sessions";
import { EditCards, type EditCall } from "./EditCards";
import { TimelineEntry } from "./Items";
import { readerRows, checkName, turnNames } from "./reader";
import { ReaderControls, useReader } from "./ReaderControls";

const edit = toolItem(3, {
  kind: "edit",
  changes: Array.from({ length: 5 }, (_, i) => ({
    path: "src/" + i + ".ts",
    change: "modified",
    binary: false,
    hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: "new line" }] }],
  })),
}) as EditCall;
const read = toolItem(2, { kind: "read", path: "a.ts", lines: null });

test("group reads, consolidate completed edits after the answer, and hide work in minimal", () => {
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

test("only a change in turn settings adds a divider", () => {
  const turn = { model: "Opus", effort: "low" };
  const rows = readerRows(
    [
      userItem(1, "a", { turn }),
      userItem(2, "b", { turn }),
      userItem(3, "c", { turn: { ...turn, effort: "high" } }),
    ],
    "Balanced",
    false,
  );
  expect(rows.map((r) => r.kind === "entry" && r.divider)).toEqual([
    undefined,
    undefined,
    "Opus · High",
  ]);
});

test("a divider names the model and its level from the agent's list, and the default level", () => {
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
      userItem(2, "b", { turn: { model: "haiku", effort: null } }),
      userItem(3, "c", { turn: { model: "unlisted", effort: "max" } }),
    ],
    "Balanced",
    false,
    names,
  );
  expect(rows.map((r) => r.kind === "entry" && r.divider)).toEqual([
    undefined,
    "Haiku 5.5 · Medium",
    "unlisted · Max",
  ]);
});

test("one row per file, with four visible and all diffs closed", () => {
  render(<EditCards edits={[edit, edit]} />);
  expect(screen.getByText("5 files changed")).toBeTruthy();
  expect(screen.getByText("+10")).toBeTruthy();
  expect(screen.queryByText("src/4.ts")).toBeNull();
  fireEvent.click(screen.getByText("Show 1 more file"));
  expect(screen.queryByText("new line")).toBeNull();
  fireEvent.click(screen.getByText("src/4.ts"));
  expect(screen.getByText("Edit 2 of 2")).toBeTruthy();
});

test("copy preserves the original message text outside a session", async () => {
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
  localStorage.removeItem("whaleshark.reader.reader-spec");
});

test("recognize only direct checks and show their exit result", () => {
  expect(checkName("pnpm exec vp test")).toBe("Test");
  expect(checkName("pnpm lint")).toBe("Lint");
  expect(checkName("test -f example")).toBeUndefined();
  expect(checkName("pnpm test || true")).toBeUndefined();
  render(
    <TimelineEntry
      item={toolItem(1, { kind: "command", command: "pnpm test", exitCode: 0, output: "success" })}
      now={T0}
    />,
  );
  expect(screen.getByText("Passed")).toBeTruthy();
});

test("stopping one persistent job leaves the other job and regular shell alone", async () => {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1")],
    timelines: { s1: [userItem(1)] },
  });
  const terminals = createMockTerminalSource(source, [
    record({ job: "Web", startedBy: "agent" }),
    record({ id: "t2", job: "Server", startedBy: "agent" }),
    record({ id: "t3" }),
  ]);
  renderApp({ source, terminals });
  await openSession("s1");
  fireEvent.click(await screen.findByRole("button", { name: "Stop Web" }));
  await screen.findByRole("button", { name: "Stop Server" });
  expect(screen.queryByRole("button", { name: "Stop Web" })).toBeNull();
  const result = await terminals("local", 0, "s1").list();
  expect(result.ok && result.value.terminals.map((t) => t.id)).toEqual(["t2", "t3"]);
});
