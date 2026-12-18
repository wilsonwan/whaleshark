import type { Answer } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  addedCommand,
  badCommands,
  echoNothingReply,
  fakeCommands,
  fakeModes,
  reviewReply,
  scripts,
  slashScript,
  summaryReply,
  takeSteered,
  validCommandsInBadList,
  type Player,
} from "./fake-scripts.ts";

type Event = Record<string, unknown>;

function play(
  name: string,
  mode: string,
  options: { answer?: Answer; trusted?: boolean; opened?: string; steered?: string[] } = {},
) {
  const events: Event[] = [];
  let keys = 0;
  let sleeps = 0;
  const kept = [...(options.steered ?? [])];
  const player: Player = {
    emit: async (event) => {
      events.push(event);
    },
    sleep: async () => {
      sleeps++;
    },
    check: () => {},
    exit: () => Promise.reject(new Error("The script ended the program")),
    key: () => `key-${++keys}`,
    waitForStop: async () => {},
    answer: async () => options.answer ?? { kind: "approval", choice: "once" },
    take: async () => {
      for (let text = kept.shift(); text !== undefined; text = kept.shift()) {
        await takeSteered(player, `steer-${text}`, text, []);
      }
    },
    hasSteered: () => kept.length > 0,
    reference: undefined,
    opened: { mode: options.opened ?? mode, trusted: options.trusted ?? true },
    mode: () => mode,
    model: () => ({ model: null, thinkingLevel: null }),
    contextTokens: () => 0,
    compacted: () => {},
    attachments: [],
  };
  const run = (scripts[name] ?? slashScript(name))?.(player);
  if (run === undefined) throw new Error(`No script ${name}`);
  return run.then(() => ({
    events,
    sleeps,
    kept,
    requests: events.filter((event) => event.type === "request"),
    items: events
      .filter((event) => event.type === "item-added")
      .map((event) => event.content as Event),
  }));
}

const deny: Answer = { kind: "approval", choice: "deny" };

describe("the fake agent's modes", () => {
  test("it offers ask, accept-edits and full-access, and no auto", () => {
    expect(fakeModes).toEqual(["ask", "accept-edits", "full-access"]);
  });
});

describe("the approval script follows the mode", () => {
  test.each([
    ["ask", true],
    ["accept-edits", true],
    ["full-access", false],
  ])("in %s it asks: %s", async (mode, asks) => {
    const { requests } = await play("approval", mode);
    expect(requests).toHaveLength(asks ? 1 : 0);
  });

  test("without asking it runs the command as if it was allowed", async () => {
    const { items, events } = await play("approval", "full-access", { answer: deny });
    expect(items.some((item) => item.kind === "tool" && item.status === "running")).toBe(true);
    expect(items.at(-1)).toMatchObject({ kind: "agent", text: "The packages are installed." });
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("when it asks, a denial is respected", async () => {
    const { items } = await play("approval", "ask", { answer: deny });
    expect(items[0]).toMatchObject({ kind: "tool", status: "declined" });
  });
});

describe("the edit script follows the mode", () => {
  test.each([
    ["ask", true],
    ["accept-edits", false],
    ["full-access", false],
  ])("in %s it asks: %s", async (mode, asks) => {
    const { requests } = await play("edit", mode);
    expect(requests).toHaveLength(asks ? 1 : 0);
  });

  test("without asking it makes the edit as if it was allowed", async () => {
    const { items } = await play("edit", "accept-edits", { answer: deny });
    expect(items[0]).toMatchObject({ kind: "tool", status: "done" });
    expect(items[1]).toMatchObject({ text: "Both files are changed." });
  });

  test("when it asks, a denial leaves the files", async () => {
    const { items } = await play("edit", "ask", { answer: deny });
    expect(items[0]).toMatchObject({ kind: "tool", status: "declined" });
    expect(items[1]).toMatchObject({ text: "I left both files as they were." });
  });
});

describe("the question script asks in every mode", () => {
  test.each(fakeModes)("in %s", async (mode) => {
    const { requests } = await play("question", mode, {
      answer: { kind: "question", answers: null },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ details: { kind: "question" } });
  });
});

describe("the settings script", () => {
  test("it says the mode and trust the agent was opened with, and the mode it is in now", async () => {
    const { items, events } = await play("settings", "full-access", { opened: "ask" });
    expect(items).toEqual([
      expect.objectContaining({
        kind: "agent",
        text: "Opened in ask, trusted. Now in full-access.",
        streaming: false,
      }),
    ]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("it says when the project was not trusted", async () => {
    const { items } = await play("settings", "accept-edits", {
      opened: "accept-edits",
      trusted: false,
    });
    expect(items[0]).toMatchObject({
      text: "Opened in accept-edits, not trusted. Now in accept-edits.",
    });
  });
});

describe("the steps script", () => {
  const toolSteps = [1, 2, 3, 4, 5].map((step) =>
    expect.objectContaining({
      kind: "tool",
      tool: expect.objectContaining({ command: `pnpm run step-${step}` }),
    }),
  );

  test("it runs five commands and closes with a message", async () => {
    const { items, events } = await play("steps", "full-access");
    expect(items).toEqual([...toolSteps, expect.objectContaining({ kind: "agent" })]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
    expect(events.some((event) => event.type === "message-taken")).toBe(false);
  });

  test("it takes the kept messages between two tools, and before the next", async () => {
    const { events, items, kept } = await play("steps", "full-access", { steered: ["a", "b"] });
    expect(items.map((item) => item.kind === "agent" && item.text)).toEqual([
      false,
      "Steered: a",
      "Steered: b",
      false,
      false,
      false,
      false,
      "All five steps are done.",
    ]);
    expect(events.filter((event) => event.type === "message-taken")).toEqual([
      { type: "message-taken", key: "steer-a" },
      { type: "message-taken", key: "steer-b" },
    ]);
    expect(events[events.findIndex((event) => event.type === "message-taken") - 1]).toMatchObject({
      type: "item-changed",
    });
    expect(kept).toEqual([]);
  });
});

describe("the deaf-steer script", () => {
  test("it plays as steps and never takes a kept message", async () => {
    const { events, items, kept } = await play("deaf-steer", "full-access", { steered: ["a"] });
    expect(items).toHaveLength(6);
    expect(events.some((event) => event.type === "message-taken")).toBe(false);
    expect(kept).toEqual(["a"]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });
});

describe("the late-steer script", () => {
  test("it ends at once when a message is kept, leaving it for the end of the turn", async () => {
    const { events, items, sleeps, kept } = await play("late-steer", "full-access", {
      steered: ["a"],
    });
    expect(items).toHaveLength(1);
    expect(sleeps).toBe(0);
    expect(kept).toEqual(["a"]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("it waits for a message, and gives up after 60 seconds", async () => {
    const { sleeps, events } = await play("late-steer", "full-access");
    expect(sleeps).toBe(120);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });
});

describe("the commands scripts", () => {
  test("commands-change reports the three commands and a fourth, replies, and ends the turn", async () => {
    const { events, items } = await play("commands-change", "full-access");
    expect(events[0]).toEqual({ type: "commands", commands: [...fakeCommands, addedCommand] });
    expect(items).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("commands-bad reports a bad name, a long description, two of one name and 600 valid ones, and ends the turn", async () => {
    const { events } = await play("commands-bad", "full-access");
    const reported = events[0]?.commands as Record<string, unknown>[];
    expect(events[0]?.type).toBe("commands");
    expect(reported).toHaveLength(validCommandsInBadList + 4);
    expect(reported).toEqual(badCommands());
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });
});

describe("a message whose first word is one of the fake's commands", () => {
  test.each([
    ["/echo hello", "hello"],
    ["/echo   two  words ", "two  words"],
    ["/echo", echoNothingReply],
    ["/review src/a.ts", reviewReply],
    ["/summary", summaryReply],
  ])("%s replies %s and ends the turn", async (text, reply) => {
    const { items, events } = await play(text, "full-access");
    expect(items).toEqual([expect.objectContaining({ kind: "agent", text: reply })]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("other text plays no slash script", () => {
    expect(slashScript("echo hello")).toBeUndefined();
    expect(slashScript("/other")).toBeUndefined();
    expect(slashScript("/echoes")).toBeUndefined();
  });
});
