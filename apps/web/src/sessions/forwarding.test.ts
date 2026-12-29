import { describe, expect, test } from "vite-plus/test";
import { forwarding } from "./forwarding";

describe("forwarding", () => {
  test("calls what the holder has at the time of the call", () => {
    const calls: string[] = [];
    const latest: { current: { say: (word: string) => string } | null } = {
      current: { say: (word) => (calls.push("first " + word), "first") },
    };
    const forwarded = forwarding(latest);
    expect(forwarded.say("one")).toBe("first");
    latest.current = { say: (word) => (calls.push("second " + word), "second") };
    expect(forwarded.say("two")).toBe("second");
    expect(calls).toEqual(["first one", "second two"]);
  });
});
