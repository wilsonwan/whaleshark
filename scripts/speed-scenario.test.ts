import { fileURLToPath } from "node:url";
import { afterAll, expect, test } from "vite-plus/test";
import { removeIsolatedEnvironment } from "../apps/server/src/test-support.ts";
import { playScenario, whyOneComputer } from "./speed-scenario.ts";

const checkout = fileURLToPath(new URL("..", import.meta.url));

afterAll(removeIsolatedEnvironment);

test("plays every part of the scenario with this checkout and times it", async () => {
  const withTwoComputers = !!process.env.CI || whyOneComputer(checkout) === undefined;
  const times = await playScenario({ checkout, turns: 3, withTwoComputers });
  expect(Object.keys(times)).toEqual([
    "start, nothing there yet",
    "start, with a long session",
    "open the long session",
    "read all of it",
    "send a message",
    "a turn with six tools",
    "first output of a long answer",
    "all of a long answer",
    ...(withTwoComputers ? ["join a hub", "sign in through the hub"] : []),
  ]);
  for (const [name, ms] of Object.entries(times)) expect(ms, name).toBeGreaterThan(0);
}, 60_000);

test("leaves two computers out for a version from before the hub", () => {
  expect(whyOneComputer("/nowhere")).toBeDefined();
});
