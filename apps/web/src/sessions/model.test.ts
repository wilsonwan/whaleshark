import { describe, expect, test } from "vite-plus/test";
import { day, hour, minute, needing, session, T0 } from "../test/sessions";
import { arrange, byLastActivity, placement, type Session } from "./model";

const ids = (sessions: readonly Session[]) => sessions.map((entry) => entry.id);

describe("placement", () => {
  test("a session that needs the user is in Needs you, whatever else is set", () => {
    const all = { archivedAt: T0, snoozedUntil: T0 + hour, pinnedAt: T0 };
    expect(placement(needing("a", "approval", T0, all), T0)).toBe("needs-you");
  });

  test("an archived session is in Archived, before snoozed and pinned", () => {
    expect(
      placement(session("a", { archivedAt: T0, snoozedUntil: T0 + hour, pinnedAt: T0 }), T0),
    ).toBe("archived");
  });

  test("a session snoozed until a later time is in Snoozed, before pinned", () => {
    expect(placement(session("a", { snoozedUntil: T0 + minute, pinnedAt: T0 }), T0)).toBe(
      "snoozed",
    );
  });

  test("a snooze whose time has passed no longer applies", () => {
    expect(placement(session("a", { snoozedUntil: T0 }), T0)).toBe("sessions");
    expect(placement(session("a", { snoozedUntil: T0 - minute, pinnedAt: T0 }), T0)).toBe("pinned");
  });

  test("a pinned session is pinned, and any other is in Sessions", () => {
    expect(placement(session("a", { pinnedAt: T0 }), T0)).toBe("pinned");
    expect(placement(session("a", { state: "working" }), T0)).toBe("sessions");
  });
});

describe("ordering", () => {
  test("Needs you is ordered by when the request was made, oldest first", () => {
    const arranged = arrange(
      [
        needing("late", "question", T0 - minute, { lastActivity: T0 - hour }),
        needing("early", "secret", T0 - hour, { lastActivity: T0 }),
      ],
      T0,
    );
    expect(ids(arranged["needs-you"])).toEqual(["early", "late"]);
  });

  test("Sessions has pinned sessions first, newest pinned first, then the rest by last activity", () => {
    const arranged = arrange(
      [
        session("old", { lastActivity: T0 - hour }),
        session("pinned-early", { pinnedAt: T0 - hour, lastActivity: T0 }),
        session("new", { lastActivity: T0 - minute }),
        session("pinned-late", { pinnedAt: T0 - minute, lastActivity: T0 - 5 * hour }),
      ],
      T0,
    );
    expect(ids(arranged.sessions)).toEqual(["pinned-late", "pinned-early", "new", "old"]);
  });

  test("those back from a snooze follow the pinned ones, the latest first, until they are read", () => {
    const rows = [
      session("active", { lastActivity: T0 }),
      session("back", { lastActivity: T0 - day, unread: true, wokeAt: T0 - hour }),
      session("later", { lastActivity: T0 - 2 * day, unread: true, wokeAt: T0 - minute }),
      session("pinned", { pinnedAt: T0 - hour, lastActivity: T0 - day }),
      session("worked", { lastActivity: T0 - minute, unread: true, wokeAt: T0 - hour }),
    ];
    expect(ids(arrange(rows, T0).sessions)).toEqual([
      "pinned",
      "later",
      "back",
      "active",
      "worked",
    ]);
    const read = rows.map((row) => ({ ...row, unread: false }) as Session);
    expect(ids(arrange(read, T0).sessions)).toEqual([
      "pinned",
      "active",
      "later",
      "worked",
      "back",
    ]);
  });

  test("Snoozed is ordered by wake time, soonest first, and Archived by archived at, newest first", () => {
    const arranged = arrange(
      [
        session("wakes-late", { snoozedUntil: T0 + 2 * hour }),
        session("wakes-soon", { snoozedUntil: T0 + hour }),
        session("archived-early", { archivedAt: T0 - hour }),
        session("archived-late", { archivedAt: T0 - minute }),
      ],
      T0,
    );
    expect(ids(arranged.snoozed)).toEqual(["wakes-soon", "wakes-late"]);
    expect(ids(arranged.archived)).toEqual(["archived-late", "archived-early"]);
  });

  test("Archived at the same time is ordered by id, highest first, as the server orders it", () => {
    const arranged = arrange(
      [
        session("a", { archivedAt: T0 }),
        session("c", { archivedAt: T0 }),
        session("b", { archivedAt: T0 }),
      ],
      T0,
    );
    expect(ids(arranged.archived)).toEqual(["c", "b", "a"]);
  });

  test("a change of state does not move a row", () => {
    const list = [
      session("a", { lastActivity: T0 - minute }),
      session("b", { lastActivity: T0 - 2 * minute }),
      session("c", { lastActivity: T0 - 3 * minute }),
    ];
    const before = ids(arrange(list, T0).sessions);
    const changed = list.map((entry, index) =>
      index === 1 ? session("b", { ...entry, state: "error" }) : entry,
    );
    expect(ids(arrange(changed, T0).sessions)).toEqual(before);
  });

  test("by last activity puts the newest first", () => {
    expect(
      ids(byLastActivity([session("a", { lastActivity: 1 }), session("b", { lastActivity: 2 })])),
    ).toEqual(["b", "a"]);
  });
});
