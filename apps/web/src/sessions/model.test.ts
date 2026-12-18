import { describe, expect, test } from "vite-plus/test";
import { hour, minute, needing, session, T0 } from "../test/sessions";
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

  test("each session is in exactly one list", () => {
    const list = [
      needing("n", "trust", T0, { pinnedAt: T0 }),
      session("a", { archivedAt: T0 }),
      session("s", { snoozedUntil: T0 + hour }),
      session("p", { pinnedAt: T0 }),
      session("x"),
    ];
    const arranged = arrange(list, T0);
    expect(Object.values(arranged).flatMap(ids).sort()).toEqual(["a", "n", "p", "s", "x"]);
  });

  test("by last activity puts the newest first", () => {
    expect(
      ids(byLastActivity([session("a", { lastActivity: 1 }), session("b", { lastActivity: 2 })])),
    ).toEqual(["b", "a"]);
  });
});

describe("types", () => {
  test("a needs you session without a request, and a request on another state, do not compile", () => {
    const base = session("a");
    const summary = { id: "r1", kind: "trust", at: T0, seq: 1 } as const;
    // @ts-expect-error A session that needs the user must have its request.
    const missing: Session = { ...base, state: "needs-you" };
    // @ts-expect-error No other state may have a request.
    const extra: Session = { ...base, state: "working", request: summary };
    const valid: Session = { ...base, state: "needs-you", request: summary };
    expect([missing, extra, valid]).toHaveLength(3);
  });
});
