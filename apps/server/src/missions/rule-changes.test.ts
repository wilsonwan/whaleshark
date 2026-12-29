import { expect, test, describe, onTestFinished, vi } from "vite-plus/test";
import { itemContentSchema, missionLimits, type ItemContent } from "@whaleshark/protocol";
import { goOnAfterMs } from "../cut-off.ts";
import { PatientDatabase } from "../full-disk.ts";
import { migrations } from "../migrations.ts";
import {
  asksWith,
  changedLines,
  editedRules,
  ownWords,
  type RuleEdit,
  rulesChangedText,
  rulesUndoneText,
  withoutChange,
} from "./rule-changes.ts";
import { MissionStore, newId } from "./store.ts";
import { addParts, begin, type Harness, launchPart, settle, setup } from "./test-missions.ts";
import { question } from "./test-pauses.ts";
import { gatherMs, togetherNote } from "./together.ts";

describe("the edits", () => {
  const change = (rules: string, ...edits: RuleEdit[]) => editedRules(rules, edits);
  const add = { new: "- new" };

  test.each([
    ["to empty rules", "", add, "- new"],
    ["without a line break at the end", "- a", add, "- a\n- new"],
    ["with a line break at the end", "- a\n", add, "- a\n- new"],
    ["that begins with a line break", "- a", { new: "\n- new" }, "- a\n- new"],
  ])("add a rule %s", (_, rules, edit, expected) => {
    expect(change(rules, edit)).toBe(expected);
  });

  test("replace a piece and leave the rest to the letter", () => {
    const rules = "- a \n\n\t- Merge when the checks pass.  \n- c\r\n";
    const edit = { old: "when the checks pass", new: "only after I have looked" };
    expect(change(rules, edit)).toBe("- a \n\n\t- Merge only after I have looked.  \n- c\r\n");
    expect(change("- $1", { old: "$1", new: "$& and $$" })).toBe("- $& and $$");
  });

  test.each([
    ["a line in the middle", "- a\n- b\n- c", "- b", "- a\n- c"],
    ["the first line", "- a\n- b", "- a", "- b"],
    ["the last line", "- a\n- b", "- b", "- a"],
    ["the last line before a line break", "- a\n- b\n", "- b", "- a\n"],
    ["the only line", "- a", "- a", ""],
    ["a line with its break", "- a\n- b\n- c", "- b\n", "- a\n- c"],
    ["a line with the break before it", "- a\n- b\n- c", "\n- b", "- a\n- c"],
    ["a line with both breaks", "- a\n- b\n- c", "\n- b\n", "- a\n- c"],
    ["several lines", "- a\n- b\n- c\n- d", "- b\n- c", "- a\n- d"],
    ["the words of an indented line", "- a\n  - b\n- c", "- b", "- a\n- c"],
    ["the words and the break of an indented line", "- a\n  - b\n- c", "- b\n", "- a\n- c"],
    ["the end of a line", "- a, not on Fridays\n- b", ", not on Fridays", "- a\n- b"],
    ["the end of a line with its break", "- a, never\n- b", ", never\n", "- a\n- b"],
    ["the start of a line", "- Always ask", "Always ", "- ask"],
    ["a line beside an empty one", "- a\n\n- b\n- c", "- b\n", "- a\n\n- c"],
    ["a line of Windows", "- a\r\n- b\r\n- c", "- b", "- a\r\n- c"],
    ["the last line of Windows", "- a\r\n- b", "- b", "- a"],
  ])("take out %s", (_, rules, old, expected) => {
    expect(change(rules, { old, new: "" })).toBe(expected);
  });

  test("are done in order, each on what the one before left", () => {
    const edits = [{ old: "- a", new: "- b" }, { old: "- b", new: "- c" }, add];
    expect(change("- a", ...edits)).toBe("- c\n- new");
  });

  const long = "x".repeat(missionLimits.rules);
  test.each<[string, string, RuleEdit[], RegExp]>([
    ["a piece that is not there", "- a", [add, { old: "- b", new: "" }], /edit 2 stands nowhere/],
    ["a piece that is there twice", "- a\n- a", [{ old: "- a", new: "- b" }], /edit 1.*longer/],
    ["a piece that overlaps itself", "aaa", [{ old: "aa", new: "b" }], /more than once/],
    ["an addition without words", "- a", [{ new: "" }], /needs words/],
    ["an addition of white space", "- a", [{ new: " \n" }], /needs words/],
    ["too many characters", long, [{ new: "ab" }], /3 characters too long/],
    ["a change of nothing", "- a", [{ old: "- a", new: "- a" }], /already/],
    ["changes that add up to nothing", "- a", [add, { old: "- new", new: "" }], /already/],
  ])("refuse %s", (_, rules, edits, message) => {
    expect(() => change(rules, ...edits)).toThrow(message);
  });

  test("count characters as the limit does", () => {
    const rules = "🐋".repeat(missionLimits.rules - 2);
    expect(change(rules, { new: "🐋" })).toBe(`${rules}\n🐋`);
  });
});

describe("the person's own words", () => {
  const text = "Add to the rules:  give\ntimes in MINUTES.";
  test.each([
    ["the words as they are", text, "give\ntimes in MINUTES", true],
    ["other white space and case", text, " ADD to the rules: give times in minutes. ", true],
    ["other words", text, "never run tests", false],
    ["one letter", "y", "Y", true],
    ["another script", "ルールに追加:時間は分で", "時間は分で", true],
    ["a quoted line", "What is this?\n> Add a rule", "add a rule", false],
    ["an indented quoted line", "Hm\n  >> Add a rule", "add a rule", false],
    ["what follows a quote", "> Something\n\nYes, add it", "yes, add it", true],
    ["words around a quote as if they were one", "Add\n> x\na rule", "add a rule", false],
    ["a block of code", "See\n```md\nadd a rule\n```\nand tell me", "add a rule", false],
    ["what follows a block of code", "```\nx\n```\nadd a rule", "add a rule", true],
    [
      "a block that a shorter fence does not end",
      "````\n```\nadd a rule\n````",
      "add a rule",
      false,
    ],
    ["a block of tildes in a list", "- ~~~\n  add a rule\n  ~~~", "add a rule", false],
    ["a block without an end", "Look\n```\nadd a rule", "add a rule", false],
    ["code within a line", "```x``` is code\nadd a rule", "add a rule", true],
    ["the question of a card", "“Shall I add a rule?”\n\nNo", "add a rule", false],
    ["the answer to a card", "“Shall I add a rule?”\n\nYes", "yes", true],
    ["a question with a quote", "“He said “add it”\n\nand so on?”\n\nNo", "and so on", false],
    ["an answer after such a question", "“He said “add it”\n\nand so on?”\n\nNo", "no", true],
    ["words in quotation marks", "“Never on Fridays” is a rule", "never on fridays", true],
  ])("hold or leave out %s", (_, message, asked, expected) => {
    expect(asksWith(asked, message)).toBe(expected);
  });

  test("leave out what quotes names, whatever it looks like", () => {
    const message = "Before\n\nadd a rule\n\nafter";
    const quotes = [{ item: "i", seq: 1, start: 8, end: 18 }];
    expect(asksWith("add a rule", message)).toBe(true);
    expect(asksWith("add a rule", message, quotes)).toBe(false);
    expect(ownWords(message, quotes).map((piece) => piece.trim())).toEqual(["Before", "after"]);
  });
});

describe("one change", () => {
  test.each([
    ["- a\n- b", "- a\n- b\n- c", ["- c"], []],
    ["- a\n- b\n- c", "- a\n- x\n- c", ["- x"], ["- b"]],
    ["- a\n- b\n- c", "- c", [], ["- a", "- b"]],
    ["", "- a", ["- a"], []],
    ["- a", "", [], ["- a"]],
    ["- a\n", "- a\n- b", ["- b"], []],
    ["- a\n- b\n- c\n- d", "- x\n- b\n- c\n- y", ["- x", "- y"], ["- a", "- d"]],
  ])("from %j to %j is told by its lines", (before, after, added, removed) => {
    expect(changedLines(before, after)).toEqual({ added, removed });
  });

  test("of very many lines is told too", () => {
    const [before, after] = ["a\n".repeat(4000), "b\n".repeat(4000)];
    expect(changedLines(before, after).added).toHaveLength(4000);
  });

  const added = { before: "- a", after: "- a\n- b" };
  const replaced = { before: "- a\n- b", after: "- a\n- c" };
  const twoLines = { before: "- a", after: "- a\n- b\n- c" };
  const apart = { before: "- a\n- b\n- c", after: "- x\n- b\n- y" };
  test.each([
    ["nothing changed since", added, "- a\n- b", "- a"],
    ["a rule was added since", added, "- a\n- b\n- c", "- a\n- c"],
    ["another rule was changed since", replaced, "- A\n- c\n- d", "- A\n- b\n- d"],
    ["its lines moved together", twoLines, "- b\n- c\n- a", "- a"],
    ["its rule was changed", added, "- a\n- B", undefined],
    ["its rule stands there twice", added, "- b\n- a\n- b", undefined],
    ["its rule became part of another", added, "- a\n- b and more", undefined],
    ["a line came between its lines", twoLines, "- a\n- b\n- x\n- c", undefined],
    ["its lines were never together", apart, "- x\n- b\n- y\n- z", undefined],
    ["it only took something out", { before: "- a\n- b", after: "- a" }, "- a\n- c", undefined],
  ])("is taken out alone when %s", (_, change, rules, expected) => {
    expect(withoutChange(rules, change)).toBe(expected);
  });

  test("is not taken out when the rules would be too long", () => {
    const change = { before: "x".repeat(missionLimits.rules), after: "- a" };
    expect(withoutChange("- a", change)).toBe(change.before);
    expect(withoutChange("- a\n- b", change)).toBeUndefined();
  });
});

const rules = "- Merge when the checks pass.\n- Nothing on Fridays.";
const ask = "Add to the rules: give times in minutes.";
const added = "- Give times in minutes.";
const longer = `${rules}\n${added}`;
const adding = { asked: "add to the rules", edits: [{ new: added }] };

async function project(options: Parameters<typeof setup>[0] = {}) {
  const h = setup(options);
  const { id, chief } = await begin(h, { rules });
  await h.end(chief);
  return { h, id, chief };
}

const write = async (h: Harness, session: string, text = ask, more: object = {}) => {
  await h.ask("sessions.send", { session, text, ...more });
  await settle();
};
const change = (h: Harness, session: string, input: object = adding) =>
  h.result("mission_rules", input, session);
const refused = async (h: Harness, session: string, input: object = adding) => {
  const answer = await h.call("mission_rules", input, session);
  if (!("error" in answer)) throw new Error(`Not refused: ${JSON.stringify(answer)}`);
  return answer.error;
};
const missionOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).mission;
const rulesOf = async (h: Harness, id: string) => (await missionOf(h, id)).rules;
const rows = (h: Harness) => h.db.prepare("SELECT * FROM mission_rule_changes").all();
const linesOf = (h: Harness, session: string) =>
  h.sessions
    .fetch({ session })
    .items.flatMap((item) => (item.kind === "notice" && item.rules ? [item] : []));
const undo = async (h: Harness, id: string, session: string) =>
  h.ask("missions.undoRules", { id, change: linesOf(h, session).at(-1)!.rules!.change });
const lastTurn = (h: Harness, session: string) => h.agentOf(session).turns.at(-1)!;

test("the rules, the change and the line in the chat are written together", async () => {
  const { h, id, chief } = await project();
  const { updatedAt } = await missionOf(h, id);
  await write(h, chief);
  expect(await change(h, chief)).toEqual({ changed: true, characters: longer.length });
  expect(await missionOf(h, id)).toMatchObject({ rules: longer });
  expect((await missionOf(h, id)).updatedAt).toBeGreaterThan(updatedAt);
  const [line, ...more] = linesOf(h, chief);
  expect(more).toEqual([]);
  expect(line).toMatchObject({
    text: rulesChangedText,
    rules: { added, removed: "", undone: false },
  });
  expect(rows(h)).toMatchObject([
    {
      mission: id,
      id: line!.rules!.change,
      session: chief,
      item: line!.id,
      message: h.chat(chief).at(-1)!.id,
      asked: "add to the rules",
      old_rules: rules,
      new_rules: longer,
      undone_at: null,
    },
  ]);
  expect(h.failed).toEqual([]);
});

test("nothing is written when the line cannot be", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  h.db.exec(
    "CREATE TRIGGER no_line BEFORE INSERT ON timeline_items BEGIN SELECT raise(ABORT, 'no'); END",
  );
  expect(await refused(h, chief)).toMatch(/^The tool failed/);
  h.db.exec("DROP TRIGGER no_line");
  expect(await rulesOf(h, id)).toBe(rules);
  expect(rows(h)).toEqual([]);
  expect(linesOf(h, chief)).toEqual([]);
});

test("the new text has no secrets and names a thread by its title", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  const asking = h.call("ask_for_secret", { label: "Token", reason: "To publish" }, chief);
  await settle();
  await h.ask("sessions.answer", {
    session: chief,
    request: h.data(chief).request!.id,
    answer: { kind: "secret", value: "marzipan-123" },
  });
  await asking;
  const edits = [{ new: "- Use marzipan-123 in [Basket](thread:abc)." }];
  await change(h, chief, { ...adding, edits });
  expect(await rulesOf(h, id)).toMatch(/\n- Use (?!marzipan).* in Basket\.$/);
  expect(JSON.stringify([rows(h), linesOf(h, chief)])).not.toContain("marzipan");
});

test("a line shows at most 4,000 characters of what came in and went out", async () => {
  const h = setup();
  const { chief } = await begin(h, { rules: "o".repeat(5000) });
  await h.end(chief);
  await write(h, chief);
  await change(h, chief, {
    ...adding,
    edits: [{ old: "o".repeat(5000), new: "n".repeat(6000) }],
  });
  const [line] = linesOf(h, chief);
  expect(line!.rules!.added).toBe(`${"n".repeat(3999)}…`);
  expect(line!.rules!.removed).toBe(`${"o".repeat(3999)}…`);
});

const steer = async (h: Harness, session: string, text = ask) => {
  await write(h, session, text, { delivery: "steer" });
  h.report(session, { type: "message-taken", key: h.agentOf(session).steers.at(-1)!.key });
};

describe("the person asks", () => {
  test("with a message that waited", async () => {
    const { h, id, chief } = await project();
    await write(h, chief, "Hello");
    await write(h, chief, ask, { delivery: "queue" });
    expect(await refused(h, chief)).toMatch(/^invalid_input/);
    await h.end(chief);
    await change(h, chief);
    expect(await rulesOf(h, id)).toBe(longer);
  });

  test("with a message during the turn", async () => {
    const { h, id, chief } = await project();
    await write(h, chief, "Hello");
    await steer(h, chief);
    await change(h, chief);
    expect(await rulesOf(h, id)).toBe(longer);
  });

  test("in the first of two messages that went together, once", async () => {
    const { h, id, chief } = await project({ gatherMs });
    await write(h, chief);
    await write(h, chief, "And how are you?", { delivery: "steer" });
    await h.wake(gatherMs);
    expect(lastTurn(h, chief)).toContain(togetherNote);
    await change(h, chief);
    expect(await rulesOf(h, id)).toBe(longer);
    expect(rows(h)).toMatchObject([{ message: h.chat(chief).at(-2)!.id }]);
    expect(await refused(h, chief)).toMatch(/^not_allowed: This message has already changed/);
    expect(rows(h)).toHaveLength(1);
  });

  test("in each of two messages that went together", async () => {
    const { h, id, chief } = await project({ gatherMs });
    await write(h, chief);
    await write(h, chief, "Also as a rule: no jokes", { delivery: "steer" });
    await h.wake(gatherMs);
    await change(h, chief);
    await change(h, chief, { asked: "also as a rule", edits: [{ new: "- No jokes." }] });
    expect(await rulesOf(h, id)).toBe(`${longer}\n- No jokes.`);
    const [first, second] = h.chat(chief).slice(-2);
    expect(rows(h)).toMatchObject([{ message: first!.id }, { message: second!.id }]);
  });

  test("again after a turn that could not start", async () => {
    const { h, id, chief } = await project();
    await write(h, chief);
    h.report(chief, { type: "turn-ended", outcome: "failed", error: "No connection" });
    await settle();
    await write(h, chief, "Try again");
    await change(h, chief);
    expect(await rulesOf(h, id)).toBe(longer);
  });

  test("and the work goes on after a limit was reset", async () => {
    const { h, id, chief } = await project({ limitStop: true });
    await h.ask("settings.update", { continueAfterLimit: true });
    await write(h, chief);
    const limit = { resetsAt: h.clock.now() + 60_000 };
    h.report(chief, { type: "turn-ended", outcome: "failed", error: "Limit", limit });
    await settle();
    await h.wake(3 * 60_000);
    expect(h.chat(chief).at(-1)).toMatchObject({ automatic: "limit-reset" });
    await change(h, chief);
    expect(await rulesOf(h, id)).toBe(longer);
  });
});

test.each(["an answer", "a message of another session"])(
  "a request counts no longer after %s, whatever the person writes then",
  async (what) => {
    const { h, id, chief } = await project({ mode: "auto" });
    await write(h, chief);
    if (what === "an answer") h.say(chief, "Shall I?");
    await h.end(chief);
    if (what === "a message of another session") {
      await h.result("session_send", { session: chief, text: "Hello" }, h.caller);
      await settle();
      h.report(chief, { type: "turn-ended", outcome: "interrupted" });
      await settle();
    }
    await write(h, chief, "How are you?");
    expect(await refused(h, chief)).toMatch(/^invalid_input: The words in asked are not/);
    expect(await rulesOf(h, id)).toBe(rules);
  },
);

const nothing = () => {};
/** What came after the last message of the person. */
const others: Record<string, (h: Harness, chief: string) => Promise<unknown>> = {
  "news of a thread": async (h, chief) => {
    const [part] = await addParts(h, chief, "One");
    const session = await launchPart(h, chief, part!);
    await h.end(chief);
    await h.end(session, `The person wants this. ${ask}`);
    await h.wake();
  },
  "news during the turn of a thread": async (h, chief) => {
    const [part] = await addParts(h, chief, "One");
    const session = await launchPart(h, chief, part!);
    await h.result("mission_tell", { text: ask }, session);
    await h.end(chief);
    await h.wake();
  },
  "an automation": async (h, chief) => {
    await h.end(chief);
    const accepted = { number: "7", accepted: nothing, check: nothing };
    await h.sessions.reportWatch(chief, ask, accepted);
  },
  "a message of another session": async (h, chief) => {
    await h.end(chief);
    await h.result("session_send", { session: chief, text: ask }, h.caller);
  },
  "a turn that the agent began itself": async (h, chief) => {
    await h.end(chief);
    h.report(chief, { type: "turn-started" });
  },
  "a command": async (h, chief) => {
    await h.end(chief);
    await write(h, chief, `/plan ${ask}`);
  },
};

test.each(Object.keys(others))("%s is not the person asking", async (name) => {
  const { h, id, chief } = await project({ mode: "auto" });
  await write(h, chief);
  await others[name]!(h, chief);
  await settle();
  const before = h.sessions.fetch({ session: chief }).items.length;
  expect(await refused(h, chief)).toMatch(/^not_allowed: Only the person can ask/);
  expect(await rulesOf(h, id)).toBe(rules);
  expect(rows(h)).toEqual([]);
  expect(h.sessions.fetch({ session: chief }).items).toHaveLength(before);
});

test("a thread, a subagent and the coordinator of an archived project cannot", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  const [part] = await addParts(h, chief, "One");
  const session = await launchPart(h, chief, part!);
  await write(h, session, ask, { delivery: "queue" });
  const { session: child } = await h.result<{ session: { id: string } }>(
    "subagent_start",
    { text: ask },
    chief,
  );
  await settle();
  for (const caller of [session, child.id, h.caller])
    expect(await refused(h, caller)).toMatch(/^not_allowed: Only the coordinator/);
  for (const one of [child.id, session, chief]) await h.end(one);
  await h.end(session);
  await h.end(chief);
  await h.ask("missions.archive", { id, archived: true });
  await refused(h, chief);
  expect(await rulesOf(h, id)).toBe(rules);
  expect(rows(h)).toEqual([]);
});

test("the words have to be the person's own, and the edits have to fit", async () => {
  const { h, id, chief } = await project();
  await write(h, chief, `What did it find?\n\n> ${ask}`);
  expect(await refused(h, chief)).toMatch(/^invalid_input: The words in asked are not/);
  await h.end(chief);
  await write(h, chief);
  for (const edits of [
    [{ new: added }, { old: "- Never", new: "" }],
    [{ new: " " }],
    [{ old: "- Merge", new: "- Merge" }],
  ])
    expect(await refused(h, chief, { ...adding, edits })).toMatch(/^invalid_input/);
  for (const input of [
    { ...adding, edits: [] },
    { ...adding, edits: Array(11).fill({ new: "- a" }) },
    { ...adding, asked: " " },
    { ...adding, asked: "a".repeat(201) },
    { ...adding, rules: "All new" },
  ])
    expect(await refused(h, chief, input)).toMatch(/does not fit/);
  expect(await rulesOf(h, id)).toBe(rules);
  expect(rows(h)).toEqual([]);
  expect(linesOf(h, chief)).toEqual([]);
  await change(h, chief);
  expect(await rulesOf(h, id)).toBe(longer);
});

test("the answer to a card asks with its own words only", async () => {
  const { h, id, chief } = await project();
  await write(h, chief, "Hello");
  const text = "Shall I add to the rules: give times in minutes?";
  const { ask: card } = await h.result<{ ask: string }>("mission_ask", { text }, chief);
  await h.end(chief);
  await h.ask("missions.answer", { id, ask: card, text: "Yes" });
  await settle();
  expect(await refused(h, chief)).toMatch(/^invalid_input/);
  await change(h, chief, { ...adding, asked: "yes" });
  expect(await rulesOf(h, id)).toBe(longer);
});

test("one message changes the rules once, also when that was undone", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  await change(h, chief);
  const again = { ...adding, edits: [{ new: "- More." }] };
  expect(await refused(h, chief, again)).toMatch(/^not_allowed: This message has already/);
  await undo(h, id, chief);
  expect(await refused(h, chief)).toMatch(/^not_allowed: This message has already/);
  expect(await rulesOf(h, id)).toBe(rules);
  await h.end(chief);
  await write(h, chief);
  await change(h, chief);
  expect(await rulesOf(h, id)).toBe(longer);
  expect(rows(h)).toHaveLength(2);
});

test("a thread that works hears of it at once, and one at rest with its next message", async () => {
  const { h, id, chief } = await project();
  const parts = await addParts(h, chief, "Works", "Rests");
  const [works, rests] = [
    await launchPart(h, chief, parts[0]!),
    await launchPart(h, chief, parts[1]!),
  ];
  await h.end(rests);
  await write(h, chief);
  await change(h, chief);
  const { steers } = h.agentOf(works);
  expect(steers).toHaveLength(1);
  expect(steers[0]!.text).toContain(added);
  h.report(works, { type: "message-taken", key: steers[0]!.key });
  expect(h.agentOf(rests).steers).toEqual([]);
  await write(h, rests, "Go on");
  expect(lastTurn(h, rests)).toContain(added);
  await undo(h, id, chief);
  expect(steers).toHaveLength(2);
  expect(steers[1]!.text).not.toContain(added);
});

test("the coordinator is told of an undo and of a change by hand, never of its own", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  await change(h, chief);
  await h.end(chief);
  await h.wake(60_000);
  await write(h, chief, "Thanks");
  expect(lastTurn(h, chief)).toBe("Thanks");
  await h.end(chief);
  await undo(h, id, chief);
  await h.wake(60_000);
  expect(h.data(chief).state).toBe("done");
  await write(h, chief, "Hello");
  expect(lastTurn(h, chief)).toMatch(/Nothing on Fridays.*Hello$/s);
  expect(lastTurn(h, chief)).not.toContain(added);
  await h.ask("missions.update", { id, rules: "- By hand." });
  await h.end(chief);
  await write(h, chief);
  await change(h, chief);
  await h.ask("missions.update", { id, rules: "- By hand again." });
  await steer(h, chief, "One more rule, please");
  await change(h, chief, { asked: "one more rule", edits: [{ new: "- And this." }] });
  await h.end(chief);
  await write(h, chief, "Thanks");
  expect(lastTurn(h, chief)).toContain("- By hand again.\n- And this.");
});

test("a project that reached its goal stays reached", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  const [part] = await addParts(h, chief, "One");
  await h.result("mission_part", { parts: [{ part, state: "done" }] }, chief);
  await h.result("mission_reached", { how: "Tried it" }, chief);
  await change(h, chief);
  expect(await missionOf(h, id)).toMatchObject({ state: "reached", rules: longer });
  await undo(h, id, chief);
  expect(await missionOf(h, id)).toMatchObject({ state: "reached", rules });
});

test("an undo brings the old rules back, marks the line and can be repeated", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  await change(h, chief);
  const [line] = linesOf(h, chief);
  expect((await undo(h, id, chief)).mission.rules).toBe(rules);
  const [after, ...more] = linesOf(h, chief);
  expect(more).toEqual([]);
  expect(after).toMatchObject({
    id: line!.id,
    seq: line!.seq,
    time: line!.time,
    text: rulesUndoneText,
    rules: { ...line!.rules, undone: true },
  });
  const [row] = rows(h);
  expect(row!.undone_at).not.toBeNull();
  await h.ask("missions.update", { id, rules: "- Mine." });
  expect((await undo(h, id, chief)).mission.rules).toBe("- Mine.");
  expect(rows(h)).toEqual([row]);
  expect(linesOf(h, chief)).toEqual([after]);
});

test("a change is undone during a pause too, and everybody hears of it after the pause", async () => {
  const { h, id, chief } = await project();
  const [part] = await addParts(h, chief, "Waits");
  const waits = await launchPart(h, chief, part!);
  h.report(waits, question);
  await write(h, chief);
  await change(h, chief);
  await h.end(chief);
  const { steers } = h.agentOf(waits);
  h.report(waits, { type: "message-taken", key: steers[0]!.key });
  await h.ask("missions.pause", { id, paused: true });
  expect((await undo(h, id, chief)).mission.rules).toBe(rules);
  const { mission } = await undo(h, id, chief);
  expect(mission).toMatchObject({ rules, pausedAt: expect.any(Number) });
  expect(linesOf(h, chief)).toMatchObject([{ text: rulesUndoneText, rules: { undone: true } }]);
  expect(steers).toHaveLength(1);
  await h.ask("missions.pause", { id, paused: false });
  expect(steers).toHaveLength(2);
  expect(steers[1]!.text).toContain(rules);
  expect(steers[1]!.text).not.toContain(added);
  await write(h, chief, "Hello");
  expect(lastTurn(h, chief)).toMatch(/Nothing on Fridays.*Hello$/s);
  expect(lastTurn(h, chief)).not.toContain(added);
});

test("after another change only this one is undone, or nothing", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  await change(h, chief);
  await h.ask("missions.update", { id, rules: `- First.\n${longer}\n- Last.` });
  await undo(h, id, chief);
  expect(await rulesOf(h, id)).toBe(`- First.\n${rules}\n- Last.`);
  await h.end(chief);

  await write(h, chief);
  await change(h, chief);
  const mine = (await rulesOf(h, id)).replace("minutes", "hours");
  await h.ask("missions.update", { id, rules: mine });
  const { change: last } = linesOf(h, chief).at(-1)!.rules!;
  const { error } = await h.request("missions.undoRules", { id, change: last });
  expect(error).toMatchObject({ code: "conflict", message: expect.stringMatching(/under Rules/) });
  expect(await rulesOf(h, id)).toBe(mine);
  expect(linesOf(h, chief).at(-1)!.rules!.undone).toBe(false);
  expect(rows(h).at(-1)!.undone_at).toBeNull();
});

test("an undo needs neither the line nor the server that wrote it", async () => {
  const { h, id, chief } = await project();
  await write(h, chief);
  await change(h, chief);
  const [line] = linesOf(h, chief);
  const params = { id, change: line!.rules!.change };
  const kept = h.db.prepare("SELECT * FROM timeline_items WHERE id=?").get(line!.id)!;
  h.db.prepare("DELETE FROM timeline_items WHERE id=?").run(line!.id);
  await h.end(chief);

  const after = setup({ db: h.db });
  await after.wake(goOnAfterMs);
  expect((await after.ask("missions.undoRules", params)).mission.rules).toBe(rules);
  expect(linesOf(after, chief)).toEqual([]);

  const names = Object.keys(kept);
  after.db
    .prepare(`INSERT INTO timeline_items (${names.join()}) VALUES (${names.map(() => "?").join()})`)
    .run(...Object.values(kept));
  expect(linesOf(after, chief)[0]!.rules!.undone).toBe(false);
  await after.ask("missions.undoRules", params);
  expect(linesOf(after, chief)[0]).toMatchObject({
    text: rulesUndoneText,
    rules: { undone: true },
  });
  expect(await rulesOf(after, id)).toBe(rules);
  expect(after.failed).toEqual([]);
});

test("going back in the chat leaves the rules as they are, and the new message can change them", async () => {
  const h = setup();
  Object.assign(h.agent.adapter, { copies: true });
  const { id, chief } = await begin(h, { rules });
  h.report(chief, { type: "reference", reference: "chief" });
  await h.end(chief);
  const send = async (text: string, more: object = {}) => {
    await write(h, chief, text, more);
    h.report(chief, { type: "reference", reference: `after ${text}` });
    h.report(chief, { type: "point", point: { before: text } });
  };
  await send(ask);
  await change(h, chief);
  await h.end(chief);
  const [gone] = linesOf(h, chief);
  await send("Add to the rules: times in hours.", { replaces: h.chat(chief).at(-1)!.id });
  expect(linesOf(h, chief)).toEqual([]);
  expect(await rulesOf(h, id)).toBe(longer);
  await change(h, chief, { ...adding, edits: [{ old: "minutes", new: "hours" }] });
  expect(await rulesOf(h, id)).toBe(`${rules}\n- Give times in hours.`);
  const { error } = await h.request("missions.undoRules", { id, change: gone!.rules!.change });
  expect(error?.code).toBe("conflict");
});

test("an undo is refused for another project, an unknown change, an archive and a full disk", async () => {
  const db = new PatientDatabase(":memory:");
  for (const migration of migrations) migration.run(db);
  db.exec("INSERT INTO projects(id,name,path,trust) VALUES('p','API','/srv/api','trusted')");
  let free = Infinity;
  db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
  const { h, id, chief } = await project({ db });
  onTestFinished(async () => {
    await h.sessions.close();
    db.close();
  });
  await write(h, chief);
  await change(h, chief);
  const params = { id, change: linesOf(h, chief)[0]!.rules!.change };
  const other = await begin(h);
  const code = async (changes: object = {}) =>
    (await h.request("missions.undoRules", { ...params, ...changes })).error?.code;
  expect(await code({ id: other.id })).toBe("not_found");
  expect(await code({ id: newId() })).toBe("not_found");
  expect(await code({ change: newId() })).toBe("not_found");
  await h.end(chief);
  await h.ask("missions.archive", { id, archived: true });
  expect(await code()).toBe("session_archived");
  await h.ask("missions.archive", { id, archived: false });
  await write(h, chief);
  free = 0;
  expect(await code()).toBe("storage_full");
  expect(await refused(h, chief)).toMatch(/^storage_full/);
  expect(await rulesOf(h, id)).toBe(longer);
  expect(linesOf(h, chief)).toMatchObject([{ rules: { undone: false } }]);
  expect(h.failed).toEqual([]);
});

test("an older server needs none of it", async () => {
  const { h, id, chief } = await project();
  const version = () => h.db.prepare("PRAGMA user_version").get();
  const before = version();
  await write(h, chief);
  await change(h, chief);
  expect(version()).toEqual(before);
  expect(new MissionStore(h.db).get(id).rules).toBe(longer);
  const { rules: _, ...older } = itemContentSchema.parse(linesOf(h, chief)[0]) as Extract<
    ItemContent,
    { kind: "notice" }
  >;
  expect(older).toEqual({ kind: "notice", text: rulesChangedText });
  h.db.prepare("DELETE FROM missions WHERE id=?").run(id);
  expect(rows(h)).toEqual([]);
});
