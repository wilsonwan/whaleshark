import { expect, onTestFinished, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import type { Described } from "./describe.ts";
import { Sharing } from "./sharing.ts";

const waitMs = 45_000;
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
};

test("a computer that answers after the call was over is not taken for good", async () => {
  const clock = new TestClock();
  const room: Described = {
    projects: [],
    agents: [{ id: "codex", isReady: true }],
    working: 0,
    cpuPercent: 0,
    memoryFreePercent: 100,
    turn: "normal",
    atOnce: 1,
  };
  const answers: ((described: Described) => void)[] = [];
  const sharing = new Sharing({
    clock,
    here: () => ({ computer: "lamp", name: "Lamp" }),
    describeHere: () => new Promise((resolve) => answers.push(resolve)),
    linked: () => [],
    describe: async () => undefined,
  });
  onTestFinished(() => sharing.stop());
  const find = () =>
    sharing.find(
      "one",
      { project: undefined, agent: "codex" },
      waitMs,
      new AbortController().signal,
    )!;

  const over = find();
  await settle();
  clock.advance(waitMs);
  expect(await over).toEqual({ place: 1 });
  const again = find();
  answers[0]!(room);
  await settle();
  answers[1]!(room);
  expect(await again).toMatchObject({ found: { computer: "lamp", isHere: true } });
});
