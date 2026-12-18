import { describe, expect, test } from "vite-plus/test";
import { keptLine, removalLines, sameRemoval } from "./removal";

const nothing = {
  sessions: 0,
  running: 0,
  terminals: 0,
  automations: 0,
  variables: 0,
  worktrees: 0,
  kept: { count: 0, listed: [] },
};

describe("removal lines", () => {
  test("only counts above zero get a line, in a fixed order, singular for one", () => {
    expect(removalLines(nothing)).toEqual([]);
    expect(
      removalLines({ ...nothing, sessions: 12, running: 1, automations: 2, worktrees: 1 }),
    ).toEqual([
      "12 sessions will be deleted, archived ones included",
      "1 running agent will be stopped",
      "2 automations will be removed",
      "1 worktree will be removed",
    ]);
    expect(removalLines({ ...nothing, terminals: 3, variables: 1, sessions: 1 })).toEqual([
      "1 session will be deleted, archived ones included",
      "3 open terminals will be closed",
      "1 saved variable will be deleted",
    ]);
  });

  test("kept worktrees get their own line, and none gets no line", () => {
    expect(keptLine(nothing)).toBeNull();
    const one = { count: 1, listed: [{ folder: "/w/a", branch: "a" }] };
    expect(keptLine({ kept: one })).toBe(
      "1 worktree will be kept on disk because it has unsaved work:",
    );
    expect(keptLine({ kept: { ...one, count: 2 } })).toBe(
      "2 worktrees will be kept on disk because they have unsaved work:",
    );
  });

  test("two counts are the same only when every field is", () => {
    expect(sameRemoval(nothing, { ...nothing })).toBe(true);
    expect(sameRemoval(nothing, { ...nothing, running: 1 })).toBe(false);
  });
});
