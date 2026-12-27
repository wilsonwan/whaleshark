import { expect, test } from "vite-plus/test";
import { hour, session } from "../test/sessions";
import { lastResult } from "./results";

test.each([
  ["started", undefined, "Started 2h ago", "quiet"],
  ["sent", "working", "Sent 2h ago", "working", "Working"],
  ["sent", "needs-you", "Sent 2h ago", "asks", "Needs you"],
  ["failed", "working", "Last run failed", "working", "Working"],
  ["failed", undefined, "Last run failed", "failed"],
  ["missed", undefined, "Missed 2h ago", "failed"],
  ["starting", undefined, "Starting", "working"],
  ["started", "working", "Started 2h ago", "working", "Working"],
  ["started", "needs-you", "Started 2h ago", "asks", "Needs you"],
] as const)("%s, its run %s, reads %s", (...args) => {
  const [outcome, run, text, tone, activity] = args;
  expect(lastResult({ outcome, at: 0 }, 2 * hour, run)).toEqual({ text, tone, activity });
});

test("only the session started by the latest run can show its result", () => {
  const label = (created: number, state: "done" | "stopped") =>
    lastResult(
      { outcome: "started", at: 1 },
      2 * hour + 1,
      undefined,
      session("s", { state, created }),
    ).text;
  expect(label(0, "done")).toBe("Started 2h ago");
  expect(label(1, "done")).toBe("Done 2h ago");
  expect(label(1, "stopped")).toBe("Stopped 2h ago");
});

test("a stopped session shows Stopped only until a newer run starts", () => {
  const latest = session("run", { state: "stopped", created: hour });
  const result = (at: number) =>
    lastResult({ outcome: "started", at }, 3 * hour, undefined, latest);
  expect(result(hour)).toEqual({ text: "Stopped 2h ago", tone: "quiet" });
  expect(result(2 * hour)).toEqual({ text: "Started 1h ago", tone: "quiet" });
});
