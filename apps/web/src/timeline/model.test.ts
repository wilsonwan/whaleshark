import { expect, test } from "vite-plus/test";
import type { TurnEnd } from "./model";

const fields = { id: "t1", kind: "turn-end", seq: 1, rev: 1, time: 0 } as const;

test("only a failed turn end has an error text, and it always has one", () => {
  const failed: TurnEnd = { ...fields, outcome: "failed", error: "Out of memory" };
  const stopped: TurnEnd = { ...fields, outcome: "stopped" };
  // @ts-expect-error A failed turn end without an error text does not compile.
  const failedWithout: TurnEnd = { ...fields, outcome: "failed" };
  // @ts-expect-error Another outcome with an error text does not compile.
  const stoppedWith: TurnEnd = { ...fields, outcome: "stopped", error: "Out of memory" };
  // @ts-expect-error Nor does an interrupted turn with one.
  const interruptedWith: TurnEnd = { ...fields, outcome: "interrupted", error: "Gone" };
  expect([failed, stopped, failedWithout, stoppedWith, interruptedWith]).toHaveLength(5);
});
