import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, test } from "vite-plus/test";
import type { RelayLink } from "../tools/relay-link.ts";
import { McpSession } from "./mcp-session.ts";

test("a call that is cancelled while its server starts ends at once and lets go of its arguments", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const session = new McpSession({ closed: false, handle: () => {} } as unknown as RelayLink);
  const outcomes: unknown[] = [];
  const callAndCancel = async () => {
    const args = { text: "x".repeat(1000) };
    const cancel = new AbortController();
    const call = session.call("look_up", args, cancel.signal, async (outcome) => {
      outcomes.push(outcome);
    });
    cancel.abort();
    await call;
    return new WeakRef(args);
  };
  const held = [await callAndCancel(), await callAndCancel()];
  expect(outcomes).toEqual(Array(2).fill({ failure: "The call was cancelled." }));
  await expect
    .poll(() => {
      collect();
      return held.filter((one) => one.deref()).length;
    })
    .toBe(0);
});
