import { expect, test } from "vite-plus/test";
import { needing, session } from "../test/sessions";
import { ownSessions } from "./owner";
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
