import { describe, expect, test } from "vite-plus/test";
import { settingsUpdateParamsSchema } from "./settings.ts";
import { entityKinds, entityListSchema } from "./directory.ts";
import {
  isTitle,
  maxGetSessions,
  maxTitleLength,
  sessionsGetParamsSchema,
  sessionsPreviewArchiveParamsSchema,
  sessionsSetAutoArchiveParamsSchema,
  sessionsRenameParamsSchema,
  sessionsSnoozeParamsSchema,
  sessionsPinParamsSchema,
  sessionsArchiveParamsSchema,
  untilWoken,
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

const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("a session's list fields", () => {
  test("list writes keep optional session revisions and validate their counts", () => {
    for (const [schema, params] of [
      [sessionsPinParamsSchema, { session, pinned: true }],
      [sessionsArchiveParamsSchema, { session, archived: true }],
      [sessionsSnoozeParamsSchema, { session, until: null, expected: 42 }],
    ] as const) {
      expect(schema.parse(params)).toEqual(params);
      const guarded = { ...params, ifUnchanged: { epoch: "today", seq: 4 } };
      expect(schema.parse(guarded)).toEqual(guarded);
      for (const seq of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
        expect(accepts(schema, { ...params, ifUnchanged: { epoch: "today", seq } })).toBe(false);
      expect(accepts(schema, { ...params, ifUnchanged: { epoch: 7, seq: 1 } })).toBe(false);
    }
  });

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

  test("a manual snooze reads as a valid future date in the existing request and list fields", () => {
    const { until } = sessionsSnoozeParamsSchema.parse({ session, until: untilWoken });
    const data = entityKinds.session.data.parse({ ...sessionData, snoozedUntil: until });
    expect(data.snoozedUntil).toBe(8_640_000_000_000_000);
    expect(new Date(untilWoken).getTime()).toBe(untilWoken);
  });

  test("the time its snooze ended may be there or not", () => {
    expect(entityKinds.session.data.parse({ ...sessionData, wokeAt: 5 }).wokeAt).toBe(5);
    expect(entityKinds.session.data.parse(sessionData)).not.toHaveProperty("wokeAt");
    for (const wokeAt of [-1, 1.5, null, "5"])
      expect(accepts(entityKinds.session.data, { ...sessionData, wokeAt })).toBe(false);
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
  test("sessions.get takes 1 to 100 ids, each at most once", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `${session}-${index}`);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(1) })).toBe(true);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(maxGetSessions) })).toBe(true);
    expect(accepts(sessionsGetParamsSchema, { sessions: ids(maxGetSessions + 1) })).toBe(false);
    expect(accepts(sessionsGetParamsSchema, { sessions: [] })).toBe(false);
    expect(accepts(sessionsGetParamsSchema, { sessions: [session, session] })).toBe(false);
  });
});

test("automatic archive has bounded whole days and an optional archived session exemption", () => {
  for (const days of [0, 1, 1.5, 7, 365, 366, "7", null]) {
    const valid = days === 1 || days === 7 || days === 365;
    const update = { archiveIdleDays: days };
    expect(accepts(settingsUpdateParamsSchema, update)).toBe(valid);
    expect(
      accepts(sessionsPreviewArchiveParamsSchema, {
        ...update,
        archiveInactive: true,
        archiveKeepPullRequests: false,
      }),
    ).toBe(valid);
  }
  for (const neverAutoArchive of [true, false]) {
    const change = { session, neverAutoArchive };
    expect(sessionsSetAutoArchiveParamsSchema.parse(change)).toEqual(change);
    const data = { ...sessionData, archivedAt: 2, neverAutoArchive };
    expect(entityKinds.session.data.parse(data)).toEqual(data);
  }
  expect(accepts(sessionsSetAutoArchiveParamsSchema, { session })).toBe(false);
});
