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
const secretRequest = (item: ServerItem) =>
  item.kind === "request" && item.details.kind === "secret";
const examples = itemExamples
  .map(read)
  .filter((item) => item.kind !== "compaction" && !secretRequest(item));

describe("the UI's items for the server's", () => {
  test("a cleanup notice keeps the setup action ID", () => {
    const item = read({
      ...examples.find((row) => row.kind === "notice"),
      text: "Cleaned packages",
      cacheCleanup: "cleanup-1",
    });
    expect(timelineItem(item)).toStrictEqual(item);
  });

  test("a notice can lead to an agent page on this app", () => {
    const item = read({
      ...examples.find((row) => row.kind === "notice"),
      browserPage: "b".repeat(32),
      text: "The agent opened a page on port 5050 in Browser.",
    });
    expect(timelineItem(item)).toStrictEqual(item);
  });
  test("the examples hold every item kind and every tool kind", () => {
    const kinds = new Set(examples.map((item) => item.kind));
    expect([...kinds].sort()).toEqual(
      itemContentSchema.options
        .map((o) => ("shape" in o ? o.shape : o.in.shape).kind.value)
        .filter((kind) => kind !== "compaction")
        .sort(),
    );
    const toolKinds = new Set(
      examples.flatMap((item) => (item.kind === "tool" ? [item.tool.kind] : [])),
    );
    expect([...toolKinds].sort()).toEqual(toolSchema.options.map((o) => o.shape.kind.value).sort());
  });

  test.each(examples.map((item) => [`${item.kind} ${item.id}`, item] as const))(
    "%s keeps its envelope and any content the app can show",
    (_, item) => {
      expect(timelineItem(item)).toStrictEqual(JSON.parse(JSON.stringify(item)));
    },
  );

  test("an open approval keeps its background flag", () => {
    const approval = examples.find(
      (item) =>
        item.kind === "request" && item.details.kind === "approval" && item.outcome === "open",
    );
    expect(timelineItem(read({ ...approval, background: true }))).toMatchObject({
      kind: "request",
      outcome: "open",
      background: true,
    });
  });

  test("a user message keeps its turn continuation through both readers", () => {
    const message = { id: "u2", seq: 3, rev: 3, time: 0, kind: "user", text: "Skip the header" };
    const correction = { ...message, continuesTurn: true };
    expect(timelineItem(read(message))).toEqual(message);
    expect(timelineItem(read(correction))).toEqual(correction);
  });

  test("the examples hold a request item of each kind and outcome, and a declined tool", () => {
    const requests = examples.filter((item) => item.kind === "request");
    const seen = new Set(requests.map((item) => `${item.details.kind} ${item.outcome}`));
    for (const kind of ["approval", "question", "trust"]) {
      for (const outcome of ["open", "answered", "cancelled"])
        expect(seen).toContain(`${kind} ${outcome}`);
    }
    expect(seen).toContain("question dismissed");
    for (const item of requests) expect(timelineItem(item)).toMatchObject({ kind: "request" });
    const declined = examples.find((item) => item.kind === "tool" && item.status === "declined");
    expect(timelineItem(declined!)).toMatchObject({ kind: "tool", status: "declined" });
  });

  test("a failed private save retains the variable and destination", () => {
    const mcp = { name: "notes", scope: "all", variable: "NOTES_KEY" };
    const item = read({
      ...itemExamples.map(read).find(secretRequest),
      outcome: "cancelled",
      details: {
        kind: "secret",
        label: "Key for notes",
        reason: "For notes-reader",
        mcp,
        mcpSaveFailed: true,
      },
    });
    expect(timelineItem(item)).toMatchObject({
      outcome: "cancelled",
      details: {
        kind: "secret",
        what: "Key for notes",
        why: "For notes-reader",
        mcp,
        mcpSaveFailed: true,
      },
    });
  });

  test("only a dismissed secret maps to declined, with its label and optional reason", () => {
    const seen = new Set<string>();
    for (const item of itemExamples.map(read)) {
      if (item.kind !== "request" || item.details.kind !== "secret") continue;
      seen.add(item.outcome);
      expect(timelineItem(item)).toStrictEqual({
        id: item.id,
        seq: item.seq,
        rev: item.rev,
        time: item.time,
        kind: "request",
        request: item.request,
        details: { kind: "secret", what: item.details.label, why: item.details.reason },
        outcome: item.outcome === "dismissed" ? "declined" : item.outcome,
      });
    }
    expect([...seen].sort()).toEqual(["answered", "cancelled", "dismissed", "open"]);
  });

  test("an approval without a choice that allows and one that denies is an item the app cannot show", () => {
    const approval = examples.find(
      (item) => item.kind === "request" && item.details.kind === "approval",
    )!;
    if (approval.kind !== "request" || approval.details.kind !== "approval") throw new Error();
    for (const allows of [true, false]) {
      const choices = approval.details.choices.map((choice) => ({ ...choice, allows }));
      const item = timelineItem({ ...approval, details: { ...approval.details, choices } });
      expect(item).toStrictEqual({
        id: approval.id,
        seq: approval.seq,
        rev: approval.rev,
        time: approval.time,
        kind: "unknown",
      });
    }
  });

  test("a tool approval with no input keeps no input", () => {
    const approval = examples.find(
      (item) =>
        item.kind === "request" &&
        item.details.kind === "approval" &&
        item.details.subject.kind === "tool",
    )!;
    if (approval.kind !== "request" || approval.details.kind !== "approval") throw new Error();
    const subject = { kind: "tool" as const, name: "lookup_issue", input: null };
    const item = timelineItem({ ...approval, details: { ...approval.details, subject } });
    expect(item).toMatchObject({ kind: "request", details: { subject } });
  });

  test("a compaction item of each trigger and status maps to the app's", () => {
    const compactions = itemExamples.map(read).filter((item) => item.kind === "compaction");
    expect(compactions.map((item) => `${item.trigger} ${item.status}`)).toEqual([
      "manual running",
      "manual done",
      "auto done",
      "auto failed",
      "manual cancelled",
    ]);
    expect(compactions.map((server) => timelineItem(server))).toEqual([
      expect.objectContaining({ automatic: false, status: "running", tokensBefore: null }),
      expect.objectContaining({
        automatic: false,
        status: "done",
        tokensBefore: 152_300,
        tokensAfter: 18_400,
      }),
      expect.objectContaining({
        automatic: true,
        status: "done",
        tokensBefore: 198_700,
        tokensAfter: null,
      }),
      expect.objectContaining({
        automatic: true,
        status: "failed",
        error: "The agent could not summarise the conversation",
      }),
      expect.objectContaining({ automatic: false, status: "cancelled" }),
    ]);
    for (const server of compactions) {
      expect(timelineItem(server)).toMatchObject({
        kind: "compaction",
        id: server.id,
        seq: server.seq,
        rev: server.rev,
        time: server.time,
      });
    }
    expect(Object.hasOwn(timelineItem(compactions[0]!), "error")).toBe(false);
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

  test("a request item with an outcome this app does not know is an item it cannot show", () => {
    const open = examples.find((item) => item.kind === "request" && item.outcome === "open")!;
    const server = read({ ...open, outcome: "later" });
    expect(timelineItem(server)).toStrictEqual({
      id: server.id,
      seq: server.seq,
      rev: server.rev,
      time: server.time,
      kind: "unknown",
    });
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

  test.each([
    [{ outcome: "stopped", stoppedBy: "pause" }, "pause"],
    [{ outcome: "stopped", stoppedBy: "restart" }, "restart"],
    [{ outcome: "stopped", stoppedBy: "something-new" }, undefined],
    [{ outcome: "stopped" }, undefined],
    [{ outcome: "interrupted" }, undefined],
  ])("a turn that ended with %o was stopped by %s", (end, by) => {
    const item = timelineItem(read({ id: "t", seq: 1, rev: 1, time: 0, kind: "turn-end", ...end }));
    expect(item).toMatchObject({ kind: "turn-end", outcome: end.outcome });
    expect("stoppedBy" in item ? item.stoppedBy : undefined).toBe(by);
  });
});
