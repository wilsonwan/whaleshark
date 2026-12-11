import { describe, expect, test } from "vite-plus/test";
import { entityKinds, entityListSchema } from "./directory.ts";
import { eventExamples, messageExamples, methodExamples } from "./examples.ts";
import { errorCode } from "./messages.ts";
import { methods } from "./methods.ts";
import {
  isTitle,
  maxArchivedQueryLength,
  maxGetSessions,
  maxTitleInputLength,
  maxTitleLength,
  sessionsArchivedParamsSchema,
  sessionsArchivedResultSchema,
  sessionsArchiveParamsSchema,
  sessionsGetParamsSchema,
  sessionsGetResultSchema,
  sessionsMarkReadParamsSchema,
  sessionsMarkUnreadParamsSchema,
  sessionsPinParamsSchema,
  sessionsRenameParamsSchema,
  sessionsSnoozeParamsSchema,
} from "./sessions.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const sessionData = {
  project: "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b",
  agent: "fake",
  title: "",
  state: "done",
  created: 1,
  lastActivity: 1,
};

const newMethods = [
  "sessions.rename",
  "sessions.pin",
  "sessions.snooze",
  "sessions.archive",
  "sessions.markRead",
  "sessions.markUnread",
  "sessions.archived",
  "sessions.get",
] as const;

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("a session's list fields", () => {
  test("a session without them parses, and a reader takes it as read, not pinned, not snoozed and not archived", () => {
    const data = entityKinds.session.data.parse(sessionData);
    expect(data).toEqual(sessionData);
    expect({
      unread: data.unread ?? false,
      pinnedAt: data.pinnedAt ?? null,
      snoozedUntil: data.snoozedUntil ?? null,
      archivedAt: data.archivedAt ?? null,
    }).toEqual({ unread: false, pinnedAt: null, snoozedUntil: null, archivedAt: null });
  });

  test("each takes its largest value, and refuses one past it", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const full = {
      ...sessionData,
      unread: true,
      pinnedAt: max,
      snoozedUntil: max,
      archivedAt: max,
    };
    expect(entityKinds.session.data.parse(full)).toMatchObject(full);
    for (const field of ["pinnedAt", "snoozedUntil", "archivedAt"]) {
      expect(accepts(entityKinds.session.data, { ...sessionData, [field]: max + 1 })).toBe(false);
      expect(accepts(entityKinds.session.data, { ...sessionData, [field]: -1 })).toBe(false);
    }
    expect(accepts(entityKinds.session.data, { ...sessionData, unread: "yes" })).toBe(false);
  });

  test("a machine without archivedSessions parses, and its count is unknown", () => {
    const [machine] = entityListSchema.parse([
      { kind: "machine", id: "m", seq: 1, data: { name: "forge" } },
    ]);
    expect(machine?.data).toEqual({ name: "forge" });
    expect(
      entityKinds.machine.data.parse({ name: "forge", archivedSessions: Number.MAX_SAFE_INTEGER }),
    ).toEqual({ name: "forge", archivedSessions: Number.MAX_SAFE_INTEGER });
    expect(accepts(entityKinds.machine.data, { name: "forge", archivedSessions: -1 })).toBe(false);
  });
});

describe("titles", () => {
  const rename = (title: string) => sessionsRenameParamsSchema.safeParse({ session, title });

  test("a title is trimmed, and holds 1 to 100 code points", () => {
    expect(rename("  Fix the build \n").data?.title).toBe("Fix the build");
    expect(rename("🐋".repeat(maxTitleLength)).success).toBe(true);
    expect(rename("🐋".repeat(maxTitleLength + 1)).success).toBe(false);
    expect(rename("x".repeat(maxTitleLength + 1)).success).toBe(false);
    expect(rename("   ").success).toBe(false);
    expect(rename("").success).toBe(false);
  });

  test("the text before trimming holds at most 1,000 characters", () => {
    const padded = (spaces: number) => `${" ".repeat(spaces)}title`;
    expect(rename(padded(maxTitleInputLength - 5)).success).toBe(true);
    expect(rename(padded(maxTitleInputLength - 4)).success).toBe(false);
  });

  test("a control character or an unpaired surrogate is refused", () => {
    for (const text of [
      "a\nb",
      "a\u0007b",
      "a\u0000b",
      "a\u001fb",
      "a\u007fb",
      "a\ud800b",
      "\udc00",
    ]) {
      expect(rename(text).success, JSON.stringify(text)).toBe(false);
    }
    expect(rename("a\u0080b").success).toBe(true);
    expect(rename("a\u{1f40b}b").success).toBe(true);
  });

  test("every title encodes in JSON to at most 400 bytes", () => {
    for (const character of ["🐋", '"', "\\", "\u0080", "￿"]) {
      const title = character.repeat(maxTitleLength);
      expect(isTitle(title)).toBe(true);
      expect(new TextEncoder().encode(JSON.stringify(title)).length - 2).toBeLessThanOrEqual(400);
    }
  });

  test("a refusal's message does not repeat the title", () => {
    const secret = `secret${"x".repeat(200)}`;
    const issues = rename(secret).error?.issues ?? [];
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.message).not.toContain("secret");
  });
});

describe("the params of the session list's methods", () => {
  test("pin, archive and markUnread take a session and a boolean or nothing", () => {
    expect(accepts(sessionsPinParamsSchema, { session, pinned: true })).toBe(true);
    expect(accepts(sessionsPinParamsSchema, { session })).toBe(false);
    expect(accepts(sessionsArchiveParamsSchema, { session, archived: false })).toBe(true);
    expect(accepts(sessionsArchiveParamsSchema, { session, archived: "no" })).toBe(false);
    expect(accepts(sessionsMarkUnreadParamsSchema, { session })).toBe(true);
  });

  test("snooze takes a time or null", () => {
    expect(accepts(sessionsSnoozeParamsSchema, { session, until: null })).toBe(true);
    expect(accepts(sessionsSnoozeParamsSchema, { session, until: Number.MAX_SAFE_INTEGER })).toBe(
      true,
    );
    expect(
      accepts(sessionsSnoozeParamsSchema, { session, until: Number.MAX_SAFE_INTEGER + 1 }),
    ).toBe(false);
    expect(accepts(sessionsSnoozeParamsSchema, { session, until: -1 })).toBe(false);
    expect(accepts(sessionsSnoozeParamsSchema, { session })).toBe(false);
  });

  test("markRead takes an optional seq from 0 to 2^53 - 1", () => {
    expect(accepts(sessionsMarkReadParamsSchema, { session })).toBe(true);
    expect(accepts(sessionsMarkReadParamsSchema, { session, seq: 0 })).toBe(true);
    expect(accepts(sessionsMarkReadParamsSchema, { session, seq: Number.MAX_SAFE_INTEGER })).toBe(
      true,
    );
    expect(
      accepts(sessionsMarkReadParamsSchema, { session, seq: Number.MAX_SAFE_INTEGER + 1 }),
    ).toBe(false);
    expect(accepts(sessionsMarkReadParamsSchema, { session, seq: -1 })).toBe(false);
    expect(accepts(sessionsMarkReadParamsSchema, { session, seq: 1.5 })).toBe(false);
  });

  test("a query of sessions.archived holds 1 to 200 code points, not only white space", () => {
    const query = (text: string) => accepts(sessionsArchivedParamsSchema, { query: text });
    expect(query("🐋".repeat(maxArchivedQueryLength))).toBe(true);
    expect(query("🐋".repeat(maxArchivedQueryLength + 1))).toBe(false);
    expect(query("a")).toBe(true);
    expect(query("")).toBe(false);
    expect(query(" \t ")).toBe(false);
    expect(accepts(sessionsArchivedParamsSchema, {})).toBe(true);
    expect(accepts(sessionsArchivedParamsSchema, { before: { at: 1, id: session } })).toBe(true);
    expect(accepts(sessionsArchivedParamsSchema, { before: { at: -1, id: session } })).toBe(false);
    expect(accepts(sessionsArchivedParamsSchema, { before: { at: 1, id: "" } })).toBe(false);
  });

  test("sessions.get takes 1 to 100 ids, each at most once", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `${session}-${index}`);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(1) })).toBe(true);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(maxGetSessions) })).toBe(true);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(maxGetSessions + 1) })).toBe(false);
    expect(accepts(sessionsGetParamsSchema, { sessions: [] })).toBe(false);
    expect(accepts(sessionsGetParamsSchema, { sessions: [session, session] })).toBe(false);
  });

  test("a page of sessions.archived holds at most 50 sessions", () => {
    const entity = { kind: "session", id: session, seq: 1, data: sessionData };
    const page = (count: number) => ({
      epoch: "e",
      sessions: Array.from({ length: count }, () => entity),
      next: null,
    });
    expect(accepts(sessionsArchivedResultSchema, page(50))).toBe(true);
    expect(accepts(sessionsArchivedResultSchema, page(51))).toBe(false);
    expect(accepts(sessionsGetResultSchema, { epoch: "e", sessions: [entity], missing: [] })).toBe(
      true,
    );
  });
});

describe("the examples", () => {
  test("every new method has examples, each of which parses", () => {
    for (const method of newMethods) {
      const { params, result } = methodExamples[method];
      expect(params.length, method).toBeGreaterThan(0);
      expect(result.length, method).toBeGreaterThan(0);
      for (const value of params) methods[method].params.parse(value);
      for (const value of result) methods[method].result.parse(value);
    }
  });

  test("they hold a session with each new field set, a machine with its count, both pages, a missing id and the new error", () => {
    const sessions = [
      ...methodExamples["sessions.archived"].result,
      ...eventExamples["directory.changed"],
    ]
      .flatMap(
        (value) =>
          (value as { sessions?: unknown[]; entities?: unknown[] }).sessions ??
          (value as { entities: unknown[] }).entities,
      )
      .map((entity) => entity as { kind: string; data: Record<string, unknown> });
    for (const field of ["pinnedAt", "snoozedUntil", "archivedAt"]) {
      expect(
        sessions.some((entity) => typeof entity.data[field] === "number"),
        field,
      ).toBe(true);
    }
    expect(sessions.some((entity) => entity.data.unread === true)).toBe(true);
    expect(sessions.some((entity) => typeof entity.data.archivedSessions === "number")).toBe(true);
    const pages = methodExamples["sessions.archived"].result.map((value) =>
      sessionsArchivedResultSchema.parse(value),
    );
    expect(pages.some((page) => page.next === null)).toBe(true);
    expect(pages.some((page) => page.next !== null)).toBe(true);
    const gets = methodExamples["sessions.get"].result.map((value) =>
      sessionsGetResultSchema.parse(value),
    );
    expect(gets.some((value) => value.missing.length > 0)).toBe(true);
    const codes = messageExamples.reply.map(
      (reply) => (reply as { error?: { code: string } }).error?.code,
    );
    expect(codes).toContain(errorCode.sessionArchived);
    expect(errorCode.sessionArchived).toBe("session_archived");
  });
});
