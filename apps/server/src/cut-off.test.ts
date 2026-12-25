import { expect, test } from "vite-plus/test";
import { cutOffNotice, cutOffPrompt, unansweredMessage } from "./cut-off.ts";

const command = (text: string) => ({ kind: "command", text });

test("one thing is named in the sentence, several in a line each, and long names are cut", () => {
  expect(cutOffNotice({ works: [command("pnpm test")] })).toBe(
    "Whaleshark restarted, and what still ran in the background ended: the command “pnpm test”. Start it again if you still need it.",
  );
  const works = [
    { kind: "subagent", text: "Review the change" },
    { kind: "later", text: "x".repeat(200) },
    ...["a", "b", "c", "d"].map(command),
  ];
  const lines = cutOffNotice({ works }).split("\n");
  expect(lines[2]).toBe("- the subagent “Review the change”");
  expect(lines[3]!.length).toBeLessThan(90);
  expect(lines.slice(6)).toEqual([
    "- the command “c”",
    "- 1 more",
    "",
    "Start them again if you still need them.",
  ]);
});

test("the agent is told which session a subagent was, and that no person wrote it", () => {
  const work = { kind: "subagent", text: "Review", session: "s_2" };
  expect(cutOffPrompt({ works: [work] })).toMatch(
    /^\[From Whaleshark, not written by the person\].*\(s_2, /,
  );
  expect(cutOffNotice({ works: [work] })).not.toContain("s_2");
});

test("a turn that was cut off is named first, and then what ran in the background", () => {
  const start = "Whaleshark restarted in the middle of the last turn. Look at what is already done";
  expect(cutOffNotice({ works: [], turn: "goes-on" })).toBe(
    `${start} before you repeat anything, then go on.`,
  );
  expect(cutOffNotice({ works: [command("pnpm test")], turn: "told" })).toBe(
    `${start} before you repeat anything.\n\nWhat ran in the background ended too: the command “pnpm test”. Start it again if you still need it.`,
  );
});

test("a message is given again only when the agent did nothing with it", () => {
  const end = { kind: "turn-end" };
  const first = [{ kind: "user", text: "One" }, { kind: "agent", text: "Yes" }, end];
  const second = { kind: "user", text: "Two" };
  expect(unansweredMessage([...first, second, end])).toBe("Two");
  expect(unansweredMessage([...first, second, { kind: "tool" }, end])).toBeUndefined();
  expect(unansweredMessage([...first, { kind: "notice", startsTurn: true }, end])).toBeUndefined();
  expect(unansweredMessage([end])).toBeUndefined();
  expect(cutOffPrompt({ works: [], turn: "goes-on" }, "Two")).toMatch(
    /not have reached you:\n\nTwo$/,
  );
});
