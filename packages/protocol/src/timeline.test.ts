import { describe, expect, test } from "vite-plus/test";
import { agentIdSchema, entityKinds, entityListSchema, sessionStateSchema } from "./directory.ts";
import { itemExamples, methodExamples, unknownItemExamples } from "./examples.ts";
import { methods } from "./methods.ts";
import {
  maxMessageLength,
  sessionsSendParamsSchema,
  sessionsStartParamsSchema,
  sessionsStartResultSchema,
  sessionsStopParamsSchema,
  timelineFetchParamsSchema,
  timelineFetchResultSchema,
} from "./sessions.ts";
import {
  fileChangeSchema,
  itemContentSchema,
  timelineItemSchema,
  toolSchema,
  type KnownItem,
} from "./timeline.ts";

const id = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const envelope = { id: "item-1", seq: 1, rev: 1, time: 1765451100000 };
const read = (item: unknown) => timelineItemSchema.parse(item);

describe("item examples", () => {
  test("every example parses to itself", () => {
    for (const item of itemExamples) expect(read(item)).toEqual(item);
  });

  test("they cover every item kind and every tool kind", () => {
    const items = itemExamples as KnownItem[];
    expect(new Set(items.map((item) => item.kind))).toEqual(
      new Set(itemContentSchema.options.map((option) => option.shape.kind.value)),
    );
    const tools = items.flatMap((item) => (item.kind === "tool" ? [item.tool.kind] : []));
    expect(new Set(tools)).toEqual(
      new Set(toolSchema.options.map((option) => option.shape.kind.value)),
    );
  });

  test("they include a truncated output, linesOmitted, changesOmitted and a failed turn end", () => {
    const items = itemExamples as KnownItem[];
    const tools = items.flatMap((item) => (item.kind === "tool" ? [item.tool] : []));
    expect(tools.some((tool) => "outputTruncated" in tool && tool.outputTruncated)).toBe(true);
    const edits = tools.flatMap((tool) => (tool.kind === "edit" ? [tool] : []));
    expect(edits.some((edit) => edit.changes.some((change) => change.linesOmitted > 0))).toBe(true);
    expect(edits.some((edit) => edit.changesOmitted > 0)).toBe(true);
    expect(items).toContainEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: expect.any(String) }),
    );
  });

  test("timeline.fetch's examples hold items of every kind", () => {
    expect(methodExamples["timeline.fetch"].result).toContainEqual({
      items: itemExamples,
      older: false,
    });
  });
});

describe("unknown items", () => {
  test("each example is read as an unknown item, by its id, seq, rev and time", () => {
    expect(unknownItemExamples.length).toBeGreaterThan(0);
    for (const { item, read: expected } of unknownItemExamples)
      expect(read(item)).toEqual(expected);
  });

  test("an item of an unknown kind is an unknown item", () => {
    expect(read({ ...envelope, kind: "picture", url: "x" })).toEqual({
      ...envelope,
      kind: "unknown",
    });
  });

  test("an item with an unknown tool status is an unknown item", () => {
    const tool = { kind: "read", path: "a", lines: null };
    expect(read({ ...envelope, kind: "tool", tool, status: "declined", duration: null })).toEqual({
      ...envelope,
      kind: "unknown",
    });
    expect(read({ ...envelope, kind: "tool", tool, status: "done", duration: 1 })).toMatchObject({
      kind: "tool",
    });
  });

  test("an item whose fields do not match its kind is an unknown item", () => {
    expect(read({ ...envelope, kind: "agent", text: 42 })).toEqual({
      ...envelope,
      kind: "unknown",
    });
    expect(read({ ...envelope, kind: "user" })).toEqual({ ...envelope, kind: "unknown" });
  });

  test("a page with an unknown item still parses, and keeps it in place", () => {
    const result = timelineFetchResultSchema.parse({
      items: [itemExamples[0], { ...envelope, seq: 2, rev: 2, kind: "picture" }],
      older: false,
    });
    expect(result.items.map((item) => item.kind)).toEqual(["user", "unknown"]);
  });

  test("an item whose id, seq, rev or time is wrong fails", () => {
    for (const broken of [
      { ...envelope, id: "", kind: "user", text: "a" },
      { ...envelope, id: "i".repeat(101), kind: "user", text: "a" },
      { ...envelope, seq: -1, kind: "user", text: "a" },
      { ...envelope, rev: "2", kind: "user", text: "a" },
      { ...envelope, time: 1.5, kind: "user", text: "a" },
      { ...envelope, kind: 3, text: "a" },
    ]) {
      expect(timelineItemSchema.safeParse(broken).success, JSON.stringify(broken)).toBe(false);
    }
  });
});

describe("rejected combinations", () => {
  const content = (value: unknown) => itemContentSchema.safeParse(value).success;

  test("an error only on a failed turn end, and always on one", () => {
    expect(content({ kind: "turn-end", outcome: "failed", error: "Broke" })).toBe(true);
    expect(content({ kind: "turn-end", outcome: "failed" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "stopped", error: "Broke" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "interrupted", error: "" })).toBe(false);
    expect(content({ kind: "turn-end", outcome: "stopped" })).toBe(true);
  });

  test("oldPath only on a rename, and always on one", () => {
    const change = { path: "b", binary: false, hunks: [], linesOmitted: 0 };
    expect(fileChangeSchema.safeParse({ ...change, change: "renamed", oldPath: "a" }).success).toBe(
      true,
    );
    expect(fileChangeSchema.safeParse({ ...change, change: "renamed" }).success).toBe(false);
    expect(fileChangeSchema.safeParse({ ...change, change: "added", oldPath: "a" }).success).toBe(
      false,
    );
  });

  test("hunks only on a change that is not binary, and always on one", () => {
    const change = { change: "modified", path: "a", linesOmitted: 0 };
    expect(fileChangeSchema.safeParse({ ...change, binary: true }).success).toBe(true);
    expect(fileChangeSchema.safeParse({ ...change, binary: true, hunks: [] }).success).toBe(false);
    expect(fileChangeSchema.safeParse({ ...change, binary: false }).success).toBe(false);
  });

  test("an edit has at least one change", () => {
    expect(toolSchema.safeParse({ kind: "edit", changes: [], changesOmitted: 0 }).success).toBe(
      false,
    );
  });

  test("every listed field is present", () => {
    expect(
      content({ kind: "agent", author: "A", text: "t", streaming: false }),
      "model is listed",
    ).toBe(false);
    expect(
      toolSchema.safeParse({ kind: "command", command: "ls", output: null, exitCode: 0 }).success,
      "outputTruncated is listed",
    ).toBe(false);
  });
});

describe("unknown fields", () => {
  test("are dropped from an item, its tool, its changes, hunks and lines", () => {
    const item = itemExamples.find(
      (example) =>
        (example as KnownItem).kind === "tool" && JSON.stringify(example).includes("edit"),
    ) as KnownItem & { kind: "tool" };
    if (item.tool.kind !== "edit") throw new Error("expected an edit");
    const change = item.tool.changes[1];
    const hunk = change?.hunks?.[0];
    const withExtras = {
      ...item,
      extra: 1,
      tool: {
        ...item.tool,
        extra: 2,
        changes: [
          {
            ...change,
            extra: 3,
            hunks: [{ ...hunk, extra: 4, lines: hunk?.lines.map((line) => ({ ...line, x: 5 })) }],
          },
        ],
      },
    };
    expect(read(withExtras)).toEqual({
      ...item,
      tool: { ...item.tool, changes: [{ ...change, hunks: [hunk] }] },
    });
  });
});

describe("session state", () => {
  test("every known state is read as itself", () => {
    for (const state of ["idle", "working", "done", "stopped", "error"]) {
      expect(sessionStateSchema.parse(state)).toBe(state);
    }
  });

  test("a state this version does not know is read as idle", () => {
    expect(sessionStateSchema.parse("waiting")).toBe("idle");
    const [session] = entityListSchema.parse([
      {
        kind: "session",
        id,
        seq: 4,
        data: {
          project: "p",
          agent: "fake",
          title: "",
          state: "needs-approval",
          created: 1,
          lastActivity: 2,
        },
      },
    ]);
    expect(session?.data).toMatchObject({ state: "idle" });
  });

  test("the session kind's data drops unknown fields", () => {
    const data = {
      project: "p",
      agent: "fake",
      title: "",
      state: "done",
      created: 1,
      lastActivity: 2,
    };
    expect(entityKinds.session.data.parse({ ...data, pinned: true })).toEqual(data);
  });
});

describe("params", () => {
  test("an agent id is a lowercase ASCII word of 1 to 64 characters", () => {
    for (const agent of ["fake", "a", "codex2", "a".repeat(64)]) {
      expect(agentIdSchema.safeParse(agent).success, agent).toBe(true);
    }
    for (const agent of ["", "Fake", "2fa", "fake-agent", "fake agent", "é", "a".repeat(65), 7]) {
      expect(agentIdSchema.safeParse(agent).success, String(agent)).toBe(false);
    }
  });

  test("sessions.start takes a project and an agent", () => {
    expect(sessionsStartParamsSchema.safeParse({ project: id, agent: "fake" }).success).toBe(true);
    expect(sessionsStartParamsSchema.safeParse({ project: id }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ project: "", agent: "fake" }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ project: id, agent: "Fake" }).success).toBe(false);
  });

  test("sessions.send takes 1 to 100,000 characters that are not only white space", () => {
    const send = (text: unknown) =>
      sessionsSendParamsSchema.safeParse({ session: id, text }).success;
    expect(send("a")).toBe(true);
    expect(send(" default ")).toBe(true);
    expect(send("a".repeat(maxMessageLength))).toBe(true);
    expect(send("🐋".repeat(maxMessageLength))).toBe(true);
    expect(send("a".repeat(maxMessageLength + 1))).toBe(false);
    expect(send("🐋".repeat(maxMessageLength + 1))).toBe(false);
    expect(send("")).toBe(false);
    expect(send("   ")).toBe(false);
    expect(send(" \n\t  ")).toBe(false);
    expect(send(42)).toBe(false);
    expect(sessionsSendParamsSchema.safeParse({ text: "a" }).success).toBe(false);
  });

  test("sessions.stop takes a session", () => {
    expect(sessionsStopParamsSchema.safeParse({ session: id }).success).toBe(true);
    expect(sessionsStopParamsSchema.safeParse({}).success).toBe(false);
  });

  test("timeline.fetch takes a session and an optional before of 1 or more", () => {
    const fetch = (before: unknown) =>
      timelineFetchParamsSchema.safeParse({ session: id, before }).success;
    expect(fetch(undefined)).toBe(true);
    expect(fetch(1)).toBe(true);
    expect(fetch(Number.MAX_SAFE_INTEGER)).toBe(true);
    for (const before of [0, -1, 1.5, "3", 2 ** 53, null]) {
      expect(fetch(before), String(before)).toBe(false);
    }
  });

  test("unknown params are dropped", () => {
    expect(timelineFetchParamsSchema.parse({ session: id, after: 3 })).toEqual({ session: id });
    expect(sessionsStartResultSchema.parse(methodExamples["sessions.start"].result[0])).toEqual(
      methodExamples["sessions.start"].result[0],
    );
  });

  test("the method table holds the session methods", () => {
    expect(methods["sessions.start"].params).toBe(sessionsStartParamsSchema);
    expect(methods["sessions.send"].params).toBe(sessionsSendParamsSchema);
    expect(methods["sessions.stop"].params).toBe(sessionsStopParamsSchema);
    expect(methods["timeline.fetch"].params).toBe(timelineFetchParamsSchema);
  });
});
