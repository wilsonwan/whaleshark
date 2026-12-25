import { expect, test } from "vite-plus/test";
import { cutOffNotice, cutOffPrompt } from "./cut-off.ts";

const command = (text: string) => ({ kind: "command", text });

test("one thing is named in the sentence, several in a line each, and long names are cut", () => {
  expect(cutOffNotice([command("pnpm test")])).toBe(
    "Whaleshark restarted, and what still ran in the background ended: the command “pnpm test”. Start it again if you still need it.",
  );
  const works = [
    { kind: "subagent", text: "Review the change" },
    { kind: "later", text: "x".repeat(200) },
    ...["a", "b", "c", "d"].map(command),
  ];
  const lines = cutOffNotice(works).split("\n");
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
  expect(cutOffPrompt([work])).toMatch(/^\[From Whaleshark, not written by the person\].*\(s_2, /);
  expect(cutOffNotice([work])).not.toContain("s_2");
});
