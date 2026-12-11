import type { Answer } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { fakeModes, scripts, type Player } from "./fake-scripts.ts";

type Event = Record<string, unknown>;

function play(
  name: string,
  mode: string,
  options: { answer?: Answer; trusted?: boolean; opened?: string } = {},
) {
  const events: Event[] = [];
  let keys = 0;
  const player: Player = {
    emit: async (event) => {
      events.push(event);
    },
    sleep: async () => {},
    check: () => {},
    exit: () => Promise.reject(new Error("The script ended the program")),
    key: () => `key-${++keys}`,
    answer: async () => options.answer ?? { kind: "approval", choice: "once" },
    reference: undefined,
    opened: { mode: options.opened ?? mode, trusted: options.trusted ?? true },
    mode: () => mode,
  };
  const run = scripts[name]?.(player);
  if (run === undefined) throw new Error(`No script ${name}`);
  return run.then(() => ({
    events,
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
