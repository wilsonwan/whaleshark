import { expect, test } from "vite-plus/test";
import type { AdapterEvent } from "../adapter.ts";
import { quietWords, withoutQuietWords } from "./quiet-words.ts";

const content = (text: string, streaming: boolean) => ({
  kind: "agent",
  author: "Tester",
  model: null,
  streaming,
  text,
});
const add = (key: string, text: string, streaming = true): AdapterEvent => ({
  type: "item-added",
  key,
  content: content(text, streaming),
});
const change = (key: string, text: string, streaming = false): AdapterEvent => ({
  type: "item-changed",
  key,
  content: content(text, streaming),
});
const append = (key: string, text: string): AdapterEvent => ({ type: "text-appended", key, text });
const ended: AdapterEvent = { type: "turn-ended", outcome: "done" };
const tool: AdapterEvent = {
  type: "item-added",
  key: "tool",
  content: { kind: "tool", status: "running", tool: { kind: "command", command: "ls" } },
};
const context: AdapterEvent = { type: "context", used: 1, limit: 2 };

function filtered(events: readonly AdapterEvent[]): AdapterEvent[] {
  const passed: AdapterEvent[] = [];
  const take = withoutQuietWords((event) => passed.push(event));
  for (const event of events) take(event);
  return passed;
}

/** The ways in which an agent can write a message. */
const ways: Record<string, (text: string) => AdapterEvent[]> = {
  whole: (text) => [add("m", text, false)],
  "in one change": (text) => [add("m", ""), change("m", text)],
  "in single characters": (text) => [
    add("m", ""),
    ...Array.from(text, (character) => append("m", character)),
    change("m", text),
  ],
  "in two halves": (text) => [
    add("m", text.slice(0, 9)),
    append("m", text.slice(9)),
    change("m", text),
  ],
  "as whole texts that grow": (text) => [
    add("m", ""),
    ...Array.from(text, (_, index) => change("m", text.slice(0, index + 1), true)),
    change("m", text),
  ],
  "with a change that goes on": (text) => [
    add("m", text.slice(0, 9)),
    { ...change("m", text.slice(9)), appendText: true } as AdapterEvent,
  ],
  "without an end": (text) => [add("m", ""), append("m", text)],
};

const quiet = [quietWords, "(Nothing to add).", " (nothing to add)\n", "(NOTHING TO ADD.)"];
const near = [
  "(nothing to add) yet",
  "(nothing to add). The lid is on.",
  "(nothing",
  "(nothing to added)",
  "[The lid](thread:lid) is on.",
  "(The lid) is on.",
  "Nothing to add",
  "The box is there. (nothing to add)",
  "",
];

test.each(Object.keys(ways))("drops the words that come %s, and nothing else", (way) => {
  for (const text of quiet) {
    const events = ways[way]!(text);
    expect(filtered([...events, ended])).toEqual([ended]);
    expect(filtered([...events, context, tool, ended])).toEqual([context, tool, ended]);
    expect(filtered([...events, ended, change("m", text), append("m", "!")])).toEqual([ended]);
  }
  for (const text of near) {
    const events = ways[way]!(text);
    expect(filtered([...events, ended])).toEqual([...events, ended]);
    expect(filtered([...events, tool, ended])).toEqual([...events, tool, ended]);
  }
});

test("lets text through as soon as it cannot become the words", () => {
  const passed = (...events: AdapterEvent[]) => filtered(events).length;
  expect(passed(add("m", ""))).toBe(0);
  expect(passed(add("m", ""), append("m", "T"))).toBe(2);
  expect(passed(add("m", "(nothing to"))).toBe(0);
  expect(passed(add("m", "(nothing to"), append("m", " s"))).toBe(2);
  expect(passed(add("m", "(nothing to add)"), append("m", " but"))).toBe(2);
});

test.each<AdapterEvent>([
  ended,
  { type: "exited", code: 1, signal: null },
  { type: "conversation-gone" },
  { type: "request", key: "r", details: {} },
  { type: "message-taken", key: "s" },
  tool,
])("a message that has begun comes before what follows it", (event) => {
  const begun = [add("m", "(noth"), append("m", "ing")];
  expect(filtered([...begun, event])).toEqual([...begun, event]);
  expect(filtered([...begun, context, event])).toEqual([context, ...begun, event]);
});

test("what goes on beside the message neither waits nor lets it through", () => {
  const output = append("tool", "a.txt");
  const events = [tool, add("m", "(nothing"), output, append("m", " to add)"), change("m", "")];
  expect(filtered(events.slice(0, 4))).toEqual([tool, output]);
  expect(filtered([...events.slice(0, 4), ended])).toEqual([tool, output, ended]);
});

test("words that go on after another item began are not lost", () => {
  const events = [add("m", quietWords), tool, append("m", " yet"), ended];
  expect(filtered(events)).toEqual([tool, events[0], events[2], ended]);
});

test("an earlier message of the turn stays, and so does a later one", () => {
  const events = [
    add("a", "The lid is on.", false),
    add("m", quietWords, false),
    add("b", "And painted.", false),
  ];
  expect(filtered(events)).toEqual([events[0], events[2]]);
});
