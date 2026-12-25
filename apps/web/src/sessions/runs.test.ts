import { expect, test } from "vite-plus/test";
import { needing, session } from "../test/sessions";
import { ownerOf, ownSessions } from "./owner";
import { openRuns, runOf, runState } from "./runs";
import { families } from "./subagents";

const ids = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);

const run = session("run", { schedule: "a", automation: "a", state: "done" });
const helper = session("helper", { parent: "run", state: "working" });

test("a run and its subagents are no sessions of the person's own", () => {
  const rows = [
    run,
    helper,
    session("under helper", { parent: "helper" }),
    session("mine"),
    session("my helper", { parent: "mine" }),
  ];
  expect(ids(ownSessions(rows))).toEqual(["mine", "my helper"]);
  const tree = families(rows);
  expect(runOf(rows[2]!, tree)).toBe(run);
  expect(runOf(rows[4]!, tree)).toBeUndefined();
});

test("a session that the agent of a run started stays in the list", () => {
  expect(ids(ownSessions([run, session("started", { startedBy: "run" })]))).toEqual(["started"]);
});

test("a run that the person keeps, or whose automation is gone, stands in the list", () => {
  const kept = { ...run, id: "kept", kept: true } as const;
  const deleted = session("deleted", { schedule: "b" });
  const rows = [kept, session("kept helper", { parent: "kept" }), deleted];
  expect(ids(ownSessions(rows))).toEqual(["kept", "kept helper", "deleted"]);
  expect(openRuns(rows)).toEqual([]);
});

test("a run waits when a subagent of it waits, and the runs that wait come first", () => {
  const asks = needing("asks", "approval", 1, { parent: "other" });
  const other = session("other", { automation: "b", state: "working" });
  const rows = [run, helper, other, asks];
  const tree = families(rows);
  expect(runState(run, tree)).toBe("working");
  expect(runState(other, tree)).toBe("needs-you");
  expect(openRuns(rows).map(({ session, state }) => [session.id, state])).toEqual([
    ["other", "needs-you"],
    ["run", "working"],
  ]);
});

test("work that a run started on another computer belongs to the run", () => {
  const far = { machine: "desk", startedBy: "helper", startedOn: "local" };
  const rows = [
    run,
    session("helper", { parent: "run", state: "done" }),
    needing("far", "approval", 1, far),
    session("far helper", { machine: "desk", parent: "far" }),
    session("mine"),
    session("for mine", { ...far, startedBy: "mine" }),
    session("starter unknown", { ...far, startedBy: "gone" }),
  ];
  expect(ids(ownSessions(rows))).toEqual(["mine", "for mine", "starter unknown"]);
  expect(runOf(rows[3]!, families(rows))).toBe(run);
  expect(openRuns(rows).map(({ session, state }) => [session.id, state])).toEqual([
    ["run", "needs-you"],
  ]);
});

test("work on another computer stands in the list when the person keeps the run there", () => {
  const rows = [
    session("run", { automation: "a", kept: true }),
    session("far", { machine: "desk", startedBy: "run", startedOn: "local" }),
  ];
  expect(ids(ownSessions(rows))).toEqual(["run", "far"]);
});

test("two computers that each name the other as the starter do not hang the list", () => {
  const rows = [
    session("one", { startedBy: "two", startedOn: "desk" }),
    session("two", { machine: "desk", startedBy: "one", startedOn: "local" }),
  ];
  expect(ids(ownSessions(rows))).toEqual(["one", "two"]);
});

test("the sessions of a project, and what they started, are inside it on every computer", () => {
  const chat = session("chat", { mission: { id: "m" } });
  const part = session("part", { mission: { id: "m", part: "one" }, startedBy: "chat" });
  const helper = session("part helper", { parent: "part" });
  const far = session("far", { machine: "desk", startedBy: "part helper", startedOn: "local" });
  const farHelper = session("far helper", { machine: "desk", parent: "far" });
  const rows = [chat, part, helper, far, farHelper, session("mine")];
  expect(ids(ownSessions(rows))).toEqual(["mine"]);
  for (const row of [helper, far, farHelper])
    expect(ownerOf(row, families(rows))).toEqual({ kind: "mission", id: "m", session: part });
});
