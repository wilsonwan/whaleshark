import { expect, test } from "vite-plus/test";
import type { FileChange } from "../diff";
import { toolItem, userItem } from "../test/timeline";
import { recordedChanges } from "./model";

const change = (path: string, text: string): FileChange => ({
  change: "modified",
  path,
  binary: false,
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text }] }],
});

const items = [
  userItem(1),
  toolItem(2, { kind: "edit", changes: [change("src/a.ts", "one")] }),
  toolItem(3, { kind: "edit", changes: [change("src/gone.ts", "x")] }, "failed"),
  userItem(4),
  toolItem(5, { kind: "edit", changes: [change("src/b.ts", "two")], changesOmitted: 2 }),
  toolItem(6, { kind: "edit", changes: [change("src/a.ts", "three")] }),
];

test("the session's changes are every finished edit, grouped by file in the order first changed", () => {
  const recorded = recordedChanges(items, "session");
  expect(recorded.files.map((file) => [file.path, file.changes.length])).toEqual([
    ["src/a.ts", 2],
    ["src/b.ts", 1],
  ]);
  expect(recorded.omitted).toBe(2);
  expect(recorded.commandsRan).toBe(false);
});

test("the last turn's changes start at the last message", () => {
  const recorded = recordedChanges(items, "turn");
  expect(recorded.files.map((file) => [file.path, file.changes.length])).toEqual([
    ["src/b.ts", 1],
    ["src/a.ts", 1],
  ]);
});

test("a turn that the agent began itself has its own changes", () => {
  const notice = { id: "n", seq: 7, rev: 7, time: 7, kind: "notice", text: "Ended" } as const;
  const later = toolItem(8, { kind: "edit", changes: [change("src/c.ts", "four")] });
  const paths = (startsTurn?: true) =>
    recordedChanges([...items, { ...notice, startsTurn }, later], "turn").files.map(
      ({ path }) => path,
    );
  expect(paths(true)).toEqual(["src/c.ts"]);
  expect(paths()).toEqual(["src/b.ts", "src/a.ts", "src/c.ts"]);
});

test("a command that ran in the range is noted, and one that was declined is not", () => {
  const command = {
    kind: "command",
    command: "sed -i s/a/b/ x",
    exitCode: 0,
    output: null,
  } as const;
  expect(recordedChanges([...items, toolItem(7, command)], "turn").commandsRan).toBe(true);
  expect(recordedChanges([toolItem(7, command), ...items], "turn").commandsRan).toBe(false);
  expect(recordedChanges([...items, toolItem(7, command, "declined")], "turn").commandsRan).toBe(
    false,
  );
});
