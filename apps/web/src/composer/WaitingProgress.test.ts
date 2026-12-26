import { expect, test } from "vite-plus/test";
import { toolItem } from "../test/timeline";
import { waitingProgress } from "./WaitingProgress";

test("waiting messages follow the running tool and the current step", () => {
  const plan = [
    { state: "done", text: "Look" },
    { state: "doing", text: "Check" },
  ] as const;
  const tool = toolItem(
    1,
    { kind: "command", command: "make", output: null, exitCode: null, outputTruncated: false },
    "running",
  );
  expect(waitingProgress(plan, [tool], "steer")).toBe(
    "Running make · step 2 of 2 · your message is next",
  );
  expect(waitingProgress(plan, [], "follow-up")).toBe(
    "Check · step 2 of 2 · your message waits for the end",
  );
});
