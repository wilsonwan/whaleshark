import { describe, expect, test } from "vite-plus/test";
import { eventExamples } from "./examples.ts";
import { grown, GrowingItems, growth, type GrownItem } from "./grown-items.ts";
import type { TimelineItem } from "./timeline.ts";
import { timelineChangedSchema } from "./timeline-sync.ts";

const start = "The first part of a reply, which is long enough that sending it again would cost.";

const reply = (rev: number, text: string, streaming = true): TimelineItem => ({
  id: "reply",
  seq: 1,
  rev,
  time: 1,
  kind: "agent",
  author: "Agent",
  model: null,
  text,
  streaming,
});

const command = (
  rev: number,
  output: string | null,
  status: "running" | "done" = "running",
): TimelineItem => ({
  id: "command",
  seq: 2,
  rev,
  time: 1,
  kind: "tool",
  tool: { kind: "command", command: "pnpm test", output, outputTruncated: false, exitCode: null },
  status,
  duration: null,
});

/** Through JSON, as the other side reads it. */
const sent = (more: GrownItem | undefined) =>
  timelineChangedSchema.parse(
    JSON.parse(
      JSON.stringify({ session: "s", epoch: "e", previous: 0, seq: 9, items: [], grown: [more] }),
    ),
  ).grown![0]!;

describe("a version that grew", () => {
  test.each<[string, TimelineItem, TimelineItem, string, number]>([
    ["a message", reply(1, start), reply(2, start + " More."), " More.", 0],
    ["a message that ends", reply(1, start), reply(2, start, false), "", 0],
    ["a pair of surrogates", reply(1, start), reply(2, start + "🐋"), "🐋", 0],
    ["output", command(1, start), command(2, start + "\nok", "done"), "\nok", 0],
    ["output that lost its start", command(1, "ok 1\n" + start), command(2, start + "!"), "!", 5],
    [
      "output that repeats itself",
      command(1, "ok\n".repeat(400)),
      command(2, "ok\n".repeat(399) + "end"),
      "end",
      3,
    ],
  ])(
    "%s sends only what was added, and becomes the same version again",
    (_, held, now, added, dropped) => {
      const more = growth(held, now)!;
      expect(more).toMatchObject({ after: 1, dropped });
      expect(JSON.stringify(more.item)).toContain(JSON.stringify(added));
      expect(JSON.stringify(more)).not.toContain("ok 1");
      expect(JSON.stringify(more).length).toBeLessThan(JSON.stringify(now).length + 60);
      expect(grown(held, sent(more))).toEqual(now);
    },
  );

  test.each<[string, TimelineItem, TimelineItem]>([
    ["earlier text changed", reply(1, start), reply(2, start.replace("first", "[hidden]") + "!")],
    ["there is little text yet", reply(1, "Hi"), reply(2, "Hi there")],
    ["it had no output", command(1, null), command(2, start)],
    ["it ends within a pair", reply(1, start + "\ud83d"), reply(2, start + "🐋")],
    ["it is another item", reply(1, start), { ...reply(2, start + "!"), id: "other" }],
  ])("is whole when %s", (_, held, now) => {
    expect(growth(held, now)).toBeUndefined();
  });

  test("is not made from another version than the one it grew from", () => {
    const more = growth(reply(3, start), reply(4, start + "!"))!;
    expect(grown(undefined, more)).toBeUndefined();
    expect(grown(reply(2, start), more)).toBeUndefined();
    expect(grown(reply(3, start + "?"), more)).toBeUndefined();
    expect(grown(command(3, start), more)).toBeUndefined();
    const beyond = { ...more, dropped: start.length + 1, length: 1 };
    expect(grown(reply(3, start), beyond)).toBeUndefined();
  });
});

describe("the items a client holds", () => {
  test("make every event whole, in rev order, and an event that cannot be made changes nothing", () => {
    const items = new GrowingItems([reply(1, start)]);
    const more = growth(reply(1, start), reply(3, start + " a"))!;
    const lost = growth(command(1, start), command(4, start + " b"))!;
    expect(items.receive({ items: [command(2, null)], grown: [more, lost] })).toBeUndefined();
    expect(items.receive({ items: [command(4, start)], grown: [more] })).toEqual([
      reply(3, start + " a"),
      command(4, start),
    ]);
    const ended = growth(reply(3, start + " a"), reply(5, start + " a b", false))!;
    expect(items.receive({ items: [], grown: [ended] })).toEqual([reply(5, start + " a b", false)]);
    expect(items.receive({ items: [], grown: [ended] })).toBeUndefined();
  });

  test("an item of a kind this side does not know is read as an unknown one", () => {
    const item = { id: "new", seq: 1, rev: 2, time: 1, kind: "unknown" as const };
    expect(
      new GrowingItems().receive({ items: [], grown: [{ item, after: 1, dropped: 0, length: 9 }] }),
    ).toEqual([item]);
  });

  test("the example event can be made whole from the versions it names", () => {
    const { grown: examples = [] } = eventExamples["timeline.changed"]
      .map((data) => timelineChangedSchema.parse(data))
      .find((change) => change.grown)!;
    expect(examples).toHaveLength(2);
    for (const { item, after, dropped, length } of examples) {
      const added = item.kind === "agent" ? item.text : "ok 4102\n";
      const text = "x".repeat(length - added.length + dropped);
      const before =
        item.kind === "tool" && item.tool.kind === "command"
          ? { ...item, rev: after, tool: { ...item.tool, output: text } }
          : { ...item, rev: after, text };
      expect(
        new GrowingItems([before as TimelineItem]).receive({
          items: [],
          grown: [{ item, after, dropped, length }],
        }),
      ).toHaveLength(1);
    }
  });
});
