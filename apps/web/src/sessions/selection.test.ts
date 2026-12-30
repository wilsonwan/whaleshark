import { describe, expect, test } from "vite-plus/test";
import { hour, needing, session, T0 } from "../test/sessions";
import { applicable, countSessions, coveredBy, rowsBetween } from "./selection";
import { families } from "./subagents";

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

describe("rowsBetween", () => {
  const visible = ["a", "b", "c", "d"];

  test("takes both ends in the order shown, whichever way it goes", () => {
    expect(rowsBetween(visible, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rowsBetween(visible, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rowsBetween(visible, "c", "c")).toEqual(["c"]);
  });

  test("takes only the end when the anchor is not shown, and nothing when the end is not", () => {
    expect(rowsBetween(visible, "gone", "c")).toEqual(["c"]);
    expect(rowsBetween(visible, "a", "gone")).toEqual([]);
  });
});

describe("applicable", () => {
  const listed = session("listed", { unread: true });
  const pinned = session("pinned", { pinnedAt: T0 });
  const asking = needing("asking");
  const asleep = session("asleep", { snoozedUntil: T0 + hour, unread: true });
  const gone = session("gone", { archivedAt: T0 });
  const working = session("working", { state: "working" });
  const rows = [listed, pinned, asking, asleep, gone, working];
  const of = (action: Parameters<typeof applicable>[0], chosen = rows) =>
    ids(applicable(action, chosen, families(rows), T0));

  test("pins and unpins listed rows only", () => {
    expect(of("pin")).toEqual(["listed", "asking", "working"]);
    expect(of("unpin")).toEqual(["pinned"]);
  });

  test("marks unread rows as read wherever they are", () => {
    expect(of("mark as read")).toEqual(["listed", "asleep"]);
  });

  test("snoozes only rows of the Sessions list", () => {
    expect(of("snooze")).toEqual(["listed", "pinned", "working"]);
  });

  test("wakes only a current snooze and restores only archived sessions in either direction", () => {
    const expired = session("expired", { snoozedUntil: T0 });
    const waiting = needing("waiting", "approval", T0, { snoozedUntil: T0 + hour });
    const all = [gone, asleep, expired, waiting, listed];
    const tree = families(all);
    for (const [start, end] of [
      ["gone", "listed"],
      ["listed", "gone"],
    ]) {
      const range = rowsBetween(ids(all), start, end).map((id) => tree.directory.get(id)!);
      expect(ids(applicable("wake", range, tree, T0))).toEqual(["asleep"]);
      expect(ids(applicable("unarchive", range, tree, T0))).toEqual(["gone"]);
      expect(ids(applicable("snooze", range, tree, T0))).toEqual(["expired", "listed"]);
    }
  });

  test("counts selected descendants once and leaves an independent archive alone", () => {
    const root = session("root");
    const child = session("child", { parent: root.id });
    const grandchild = session("last", { parent: child.id });
    const old = session("old", { parent: child.id, archivedAt: T0 });
    const chosen = [grandchild, child, root, old];
    const tree = families(chosen);
    const targets = applicable("archive", chosen, tree, T0);
    expect(targets).toEqual([root]);
    expect(coveredBy(targets, tree, new Set(ids(chosen)))).toEqual(
      new Set(["root", "child", "last"]),
    );
    expect(applicable("unarchive", chosen, tree, T0)).toEqual([old]);
    expect(applicable("archive", chosen, tree, T0, (id) => id === "last")).toEqual([]);
  });

  test("an active hold below a session prevents archiving the family", () => {
    const child = session("child", {
      parent: listed.id,
      hold: { reason: "Checking", until: T0 + hour },
    });
    expect(applicable("archive", [listed], families([listed, child]), T0)).toEqual([]);
  });

  test("a busy child blocks restoring its group but not an independent archive", () => {
    const together = session("together", { parent: gone.id, archivedAt: T0 });
    const earlier = session("earlier", { parent: gone.id, archivedAt: T0 - hour });
    const tree = families([gone, together, earlier]);
    const restore = (busy: string) =>
      applicable("unarchive", [gone], tree, T0, (id) => id === busy);
    expect(restore(together.id)).toEqual([]);
    expect(restore(earlier.id)).toEqual([gone]);
  });

  test("archives no row whose agent runs or that is archived already", () => {
    expect(of("archive")).toEqual(["listed", "pinned", "asleep"]);
  });

  test("leaves out a session whose subagent still runs, and a subagent its parent takes along", () => {
    const parent = session("parent");
    const child = session("child", { parent: "parent" });
    const busy = session("busy");
    const runner = session("runner", { parent: "busy", state: "working" });
    const all = [parent, child, busy, runner];
    expect(ids(applicable("archive", all, families(all), T0))).toEqual(["parent"]);
    expect(ids(applicable("archive", [child], families(all), T0))).toEqual(["child"]);
  });
});

test("countSessions", () => {
  expect(countSessions(1)).toBe("1 session");
  expect(countSessions(3)).toBe("3 sessions");
});
