import { expect, test } from "vite-plus/test";
import { session, T0 } from "../test/sessions";
import { createMockSource, maxSessions } from "./mock";
import { families, treeLines, sessionTitle } from "./subagents";
import { translated, splitId } from "./whole-id";

test("ancestry stops at eight links and breaks cycles without counting the same child twice", () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    session(String(i), { parent: i ? String(i - 1) : null }),
  );
  const tree = families(rows);
  expect(tree.paths.get("8")?.broken).toBe(false);
  expect(tree.paths.get("9")?.broken).toBe(true);
  expect(tree.descendants.get("0")).toHaveLength(8);
  const cycle = families([session("a", { parent: "b" }), session("b", { parent: "a" })]);
  expect(cycle.descendants.get("a")?.map((row) => row.id)).toEqual(["b"]);
  expect(sessionTitle(session("s", { title: "a".repeat(201) }))).toBe("a".repeat(200) + "…");
});

test("qualified ids have a single machine prefix and filtered children keep their ancestry", () => {
  const raw = "🐋".repeat(200);
  const machine = "0123456789ab";
  const rows = ["local", machine].flatMap((id) =>
    [session(raw), session("child", { parent: raw })].map(translated(id).session),
  );
  const tree = families(rows);
  const child = rows[3]!;
  expect(Array.from(child.parent!)).toHaveLength(213);
  expect(splitId(child.parent!)).toEqual({ machine, id: raw });
  expect(splitId(child.parent! + "x")).toBeUndefined();
  expect(splitId(machine + "/")).toBeUndefined();
  expect(tree.descendants.get(child.parent!)).toEqual([child]);
  expect(
    treeLines([child], tree, new Set(), null).map((line) => [line.depth, line.row?.id]),
  ).toEqual([
    [0, undefined],
    [1, child.id],
  ]);
  expect(
    families([session("other", { machine }), session("a", { parent: "other" })]).paths.get("a")
      ?.broken,
  ).toBe(true);
});

test("restore is atomic, leaves earlier archives alone and allows an individual child under an archived parent", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [
      session("a"),
      session("b", { parent: "a" }),
      session("c", { parent: "a" }),
      session("d", { parent: "a", archivedAt: T0 }),
    ],
  });
  const active = () =>
    source
      .getState()!
      .sessions.filter((s) => s.archivedAt === null)
      .map((s) => s.id);
  await source.archive("a");
  expect(active()).toEqual([]);
  await source.unarchive("b");
  expect(active()).toEqual(["b"]);
  await source.archive("b");
  await source.unarchive("a");
  expect(active()).toEqual(["a", "c"]);
  await source.archive("a");
  source.put({ sessions: Array.from({ length: maxSessions - 1 }, (_, i) => session(String(i))) });
  expect(await source.unarchive("a")).toMatchObject({
    ok: false,
    failure: { code: "too_many_sessions" },
  });
  expect(active()).toHaveLength(maxSessions - 1);
  expect(active()).not.toContain("a");
});
