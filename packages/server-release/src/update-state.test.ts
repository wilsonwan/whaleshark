import { expect, test } from "vite-plus/test";
import { parseRunningUpdate, parseUpdateResult } from "./update-state.ts";

const id = "0123456789ab";

test("reads an update and its result as the scripts print them", () => {
  expect(parseRunningUpdate("none")).toBeNull();
  expect(parseRunningUpdate(`${id} itself wait 2.0.0`)).toEqual({
    id,
    by: "itself",
    state: "wait",
    version: "2.0.0",
  });
  expect(parseUpdateResult("none")).toBeNull();
  expect(parseUpdateResult("done 2.0.0 ")).toEqual({
    outcome: "done",
    version: "2.0.0",
    problem: "",
  });
  expect(parseUpdateResult("failed 2.0.0 It did not start.")).toEqual({
    outcome: "failed",
    version: "2.0.0",
    problem: "It did not start.",
  });
});

test("reads what it does not know as none", () => {
  for (const value of [
    "",
    `${id} person wait`,
    `${id} person wait 2.0.0 more`,
    `${id} someone wait 2.0.0`,
    `${id} person later 2.0.0`,
    `${id} person wait 2`,
    `${id}c person wait 2.0.0`,
  ])
    expect(parseRunningUpdate(value)).toBeNull();
  for (const value of ["", "failed", "failed x", "fail", "failed 2.0", "later 2.0.0"])
    expect(parseUpdateResult(value)).toBeNull();
});
