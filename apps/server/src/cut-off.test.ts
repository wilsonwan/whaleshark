import { maxHandoverLength, maxMessageLength } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { acpInput } from "./acp-input.ts";
import { cutOffNotice, cutOffPrompt, lastTurn } from "./cut-off.ts";
import { togetherNote } from "./missions/together.ts";
import { openCodeInput } from "./opencode-input.ts";
import { piInput } from "./pi-input.ts";
import { conversationHooks } from "./test-acp-hooks.ts";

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

test("what the agent had asked is named as neither allowed nor refused", () => {
  const cut = { works: [], turn: "goes-on", asked: true } as const;
  for (const text of [cutOffNotice(cut), cutOffPrompt(cut)])
    expect(text).toMatch(/then go on\.\n\nWhat you had asked .* nothing was allowed or refused\./);
});

test("a restart by the person is told as one, and the chat says it in one line", () => {
  const cut = {
    works: [command("pnpm test")],
    turn: "goes-on",
    asked: true,
    byPerson: true,
  } as const;
  expect(cutOffNotice(cut)).toBe("The coordinator was restarted and goes on.");
  const prompt = cutOffPrompt(cut, "Two");
  expect(cutOffPrompt({ ...cut, again: true }, "Two")).toBe(prompt);
  expect(prompt).toMatch(
    /The person restarted you in the middle of the last turn\. Look at what is already done .* then go on\./,
  );
  expect(prompt).toContain("Ask again if you still need it.");
  expect(prompt).toContain("the command “pnpm test”");
  expect(prompt).toMatch(/not have reached you:\n\nTwo$/);
  expect(prompt).not.toContain("Whaleshark restarted");
});

test("a turn that a restart of the coordinator ended is no answer, and one that a stop ended is", () => {
  const message = { kind: "user", text: "Two" };
  const end = { kind: "turn-end", outcome: "stopped" };
  expect(lastTurn([message, { ...end, stoppedBy: "restart" }])).toEqual({
    asked: false,
    message: { text: "Two", attachments: [] },
  });
  for (const stop of [end, { ...end, stoppedBy: "pause" }])
    expect(lastTurn([message, stop])).toEqual({ asked: false });
});

test("a message is given again only when the agent did nothing with it", () => {
  const end = { kind: "turn-end", outcome: "interrupted" };
  const first = [{ kind: "user", text: "One" }, { kind: "agent", text: "Yes" }, end];
  const second = { kind: "user", text: "Two", attachments: [{ id: "a" }] };
  const again = { asked: false, message: { text: "Two", attachments: ["a"] } };
  const restarted = { kind: "notice", startsTurn: true };
  expect(lastTurn([...first, second, end])).toEqual(again);
  expect(lastTurn([...first, second, end, restarted, end])).toEqual(again);
  for (const items of [
    [...first, second, { kind: "tool" }, end],
    [...first, second, { kind: "turn-end", outcome: "failed" }, restarted, end],
    [...first, restarted, end],
    [end],
  ])
    expect(lastTurn(items)).toEqual({ asked: false });
  const request = { kind: "request", outcome: "cancelled" };
  expect(lastTurn([...first, second, request, end])).toEqual({ asked: true });
  expect(lastTurn([second, request, end, restarted, end])).toEqual({ asked: false });
  expect(cutOffPrompt({ works: [], turn: "goes-on" }, "Two")).toMatch(
    /not have reached you:\n\nTwo$/,
  );
});

test.each(["single", "combined"])("a full %s message fits on restart", async (kind) => {
  const cut = { works: [], turn: "goes-on", byPerson: true } as const;
  const join = kind === "combined" ? `\n\n${togetherNote}\n\nA\n\n` : "A";
  const words = "🐋".repeat(maxMessageLength - 4) + join + "End";
  const text = cutOffPrompt(cut, words);
  const context = { handover: 0, notes: text.length - words.length + join.length - 1 };
  const pi = (prompt: string) => piInput("id", "prompt", prompt, [], false, context);
  const open = (prompt: string) => openCodeInput("id", prompt, [], undefined, false, context);
  const acp = (prompt: string) =>
    acpInput(conversationHooks, { image: false }, "id", () => 1, prompt, [], undefined, context);
  expect(pi(text).message).toBe(text);
  expect(open(text)).toEqual({ id: "id", text });
  expect((await acp(text)).prompt).toEqual([{ type: "text", text }]);
  expect(() => pi(text + "!")).toThrow();
  expect(() => open(text + "!")).toThrow();
  await expect(acp(text + "!")).rejects.toThrow();
  expect(() => piInput("id", "prompt", text, [], false)).toThrow();
  expect(() => piInput("id", "steer", text, [], false, context)).toThrow();
  const tooLong = maxHandoverLength + 1;
  for (const extra of [
    { handover: 0, notes: tooLong },
    { handover: tooLong, notes: 0 },
  ])
    expect(() => openCodeInput("id", text, [], undefined, false, extra)).toThrow();
});

test("a long message is cut so that the next one still fits beside it", () => {
  const cut = { works: [], turn: "goes-on" } as const;
  const next = "n".repeat(1000);
  const prompt = cutOffPrompt(cut, "m".repeat(maxMessageLength), next.length);
  expect(`${prompt}\n\n${next}`.length).toBeLessThanOrEqual(maxMessageLength);
  expect(prompt).toContain("mmm");
  expect(cutOffPrompt(cut, "m", maxMessageLength)).not.toContain("may not have reached");
});
