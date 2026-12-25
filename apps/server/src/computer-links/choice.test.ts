import { expect, test } from "vite-plus/test";
import { choose, type Candidate } from "./choice.ts";
import { agentsBySize, waitOf, type Described } from "./describe.ts";

const wanted = { project: "api", agent: "codex" };

const computer = (
  id: string,
  described: Partial<Described> | null = {},
  more: Partial<Candidate> = {},
): Candidate => ({
  computer: id,
  name: id,
  isHere: false,
  given: 0,
  isOftenAway: false,
  described: described
    ? {
        projects: [{ key: "api", name: "API" }],
        agents: [{ id: "codex", isReady: true }],
        working: 0,
        cpuPercent: 0,
        memoryFreePercent: 100,
        turn: "normal",
        atOnce: 4,
        ...described,
      }
    : undefined,
  ...more,
});
const chosen = (...candidates: Candidate[]) => choose(candidates, wanted);

test.each([
  ["cannot be reached", null, "Attic cannot be reached now"],
  ["has not the project", { projects: [] }, "Attic does not have the project"],
  ["has not the agent", { agents: [] }, "codex is not ready on Attic"],
  [
    "is not signed in",
    { agents: [{ id: "codex", isReady: false }] },
    "codex is not ready on Attic",
  ],
  [
    "has an agent at its limit",
    { agents: [{ id: "codex", isReady: true, isAtLimit: true }] },
    "codex is at its limit on Attic",
  ],
  ["is never chosen", { turn: "never" }, "Attic is never chosen by itself"],
  ["is too old", { turn: undefined }, "Attic needs an update of Whaleshark"],
] as const)("a computer that %s is out", (_, described, why) => {
  const attic = computer("Attic", described as Partial<Described> | null);
  expect(chosen(attic)).toEqual({ is: "none", why: [why] });
  const busy = computer("Desk", { cpuPercent: 95 });
  expect(chosen(attic, busy)).toEqual({ is: "chosen", computer: "Desk" });
});

test("this computer needs no shared name of the project, and is chosen among equals", () => {
  const here = computer("Lamp", { projects: [] }, { isHere: true });
  expect(chosen(computer("Desk"), here)).toEqual({ is: "chosen", computer: "Lamp" });
  expect(choose([computer("Desk"), here], { ...wanted, project: undefined })).toEqual({
    is: "chosen",
    computer: "Lamp",
  });
});

test.each([
  ["processors", { cpuPercent: 80 }],
  ["memory", { memoryFreePercent: 20 }],
  ["waiting", { waitPercent: 70 }],
  ["agents", { working: 2 }],
  ["turn", { turn: "less" }],
] as const)("less room by its %s gives the work to the other one", (_, busy) => {
  expect(chosen(computer("Desk", busy), computer("Attic"))).toEqual({
    is: "chosen",
    computer: "Attic",
  });
});

test("a preferred computer comes first until it has clearly less room", () => {
  const desk = computer("Desk");
  expect(chosen(desk, computer("Attic", { turn: "prefer", cpuPercent: 15 }))).toMatchObject({
    computer: "Attic",
  });
  expect(chosen(desk, computer("Attic", { turn: "prefer", cpuPercent: 60 }))).toMatchObject({
    computer: "Desk",
  });
});

test("three that begin at once do not all go to one computer", () => {
  const given = { Desk: 0, Attic: 0 };
  for (let start = 0; start < 3; start++) {
    const choice = chosen(
      computer("Desk", { atOnce: 8 }, { given: given.Desk }),
      computer("Attic", { cpuPercent: 10, atOnce: 8 }, { given: given.Attic }),
    );
    if (choice.is === "chosen") given[choice.computer as keyof typeof given]++;
  }
  expect(given).toEqual({ Desk: 2, Attic: 1 });
});

test("one that is often away is chosen only when the others are full", () => {
  const laptop = computer("Laptop", {}, { isOftenAway: true });
  expect(chosen(laptop, computer("Desk", { cpuPercent: 90 }))).toMatchObject({ computer: "Desk" });
  expect(chosen(laptop, computer("Desk", { working: 4 }))).toMatchObject({ computer: "Laptop" });
});

test("when all are full, the work waits", () => {
  expect(chosen(computer("Desk", { working: 3 }, { given: 1 }))).toEqual({ is: "full" });
});

test.each([
  [1, 1, 1],
  [8, 16, 4],
  [32, 32, 10],
  [512, 4096, 100],
])("%d processors and %d GB of memory take %d agents", (processors, memory, agents) => {
  expect(agentsBySize(processors, memory * 1024 ** 3)).toBe(agents);
});

test("the longest wait of the last minute counts", () => {
  const line = (share: string) =>
    `some avg10=99.00 avg60=${share} avg300=1.00 total=1\nfull avg10=0.00 avg60=88.00 avg300=0.00 total=0\n`;
  expect(waitOf([line("3.10"), line("28.86"), line("0.00")])).toBe(29);
  expect(waitOf(["", "unknown"])).toBe(0);
});
