import { describe, expect, test } from "vite-plus/test";
import {
  itemContentSchema,
  itemExamples,
  timelineItemSchema,
  toolSchema,
  unknownItemExamples,
  type TimelineItem as ServerItem,
} from "@whaleshark/protocol";
import { timelineItem } from "./server-items";

const read = (raw: unknown): ServerItem => timelineItemSchema.parse(raw);
const examples = itemExamples.map(read);

describe("the UI's items for the server's", () => {
  test("the examples hold every item kind and every tool kind", () => {
    const kinds = new Set(examples.map((item) => item.kind));
    expect([...kinds].sort()).toEqual(
      itemContentSchema.options.map((o) => o.shape.kind.value).sort(),
    );
    const toolKinds = new Set(
      examples.flatMap((item) => (item.kind === "tool" ? [item.tool.kind] : [])),
    );
    expect([...toolKinds].sort()).toEqual(toolSchema.options.map((o) => o.shape.kind.value).sort());
  });

  test.each(
    examples
      .filter((item) => item.kind !== "request")
      .map((item) => [`${item.kind} ${item.id}`, item] as const),
  )("%s keeps the same content", (_, item) => {
    expect(timelineItem(item)).toStrictEqual(JSON.parse(JSON.stringify(item)));
  });

  test("thinking keeps its text and whether it streams", () => {
    const thinking = examples.find((item) => item.kind === "thinking");
    expect(timelineItem(thinking!)).toMatchObject({ kind: "thinking", streaming: false });
  });

  test("an item the package reads as unknown holds only its place", () => {
    for (const { item } of unknownItemExamples) {
      const server = read(item);
      expect(timelineItem(server)).toStrictEqual({
        id: server.id,
        seq: server.seq,
        rev: server.rev,
        time: server.time,
        kind: "unknown",
      });
    }
  });

  test("cut output, dropped lines and dropped changes are kept", () => {
    const fields = {
      id: "i1",
      seq: 1,
      rev: 1,
      time: 1,
      kind: "tool",
      status: "done",
      duration: 10,
    } as const;
    const command = timelineItem({
      ...fields,
      tool: { kind: "command", command: "yes", output: "y", outputTruncated: true, exitCode: 0 },
    });
    expect(command).toMatchObject({ tool: { outputTruncated: true } });
    const edit = timelineItem({
      ...fields,
      tool: {
        kind: "edit",
        changes: [
          {
            change: "renamed",
            path: "b.ts",
            oldPath: "a.ts",
            binary: false,
            hunks: [],
            linesOmitted: 1240,
          },
          { change: "added", path: "c.png", binary: true, linesOmitted: 0 },
        ],
        changesOmitted: 3,
      },
    });
    expect(edit).toMatchObject({
      tool: {
        changesOmitted: 3,
        changes: [
          { change: "renamed", oldPath: "a.ts", linesOmitted: 1240 },
          { binary: true, linesOmitted: 0 },
        ],
      },
    });
  });
});
