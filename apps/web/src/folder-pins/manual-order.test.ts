import { expect, test } from "vite-plus/test";
import { joinProjects } from "../sessions";
import { project } from "../test/sessions";
import { folderSequence } from "./manual-order";

const shared = "shared:folder:work";
const joined = "project:a\n" + shared;
const copies = [
  { ...project("local/a", "Work"), sharedKey: "folder:work" },
  { ...project("123456789012/b", "Work"), machine: "123456789012", sharedKey: "folder:work" },
];

test("a joined folder has its earliest alias's place and moves once among unseen entries", () => {
  const folders = joinProjects([
    ...copies,
    project("c"),
    project("d"),
    { ...project("e"), archived: true },
  ]);
  const saved = [
    "project:offline",
    "project:b",
    "project:e",
    "project:c",
    shared,
    "project:a",
    "project:d",
  ];
  const order = folderSequence(folders, saved);
  for (const id of [shared, "local/a", "123456789012/b"]) expect(order.ranks.get(id)).toBe(1);
  const moved = order.move([shared, "d"], 0, 1);
  expect(moved).toEqual([
    "project:offline",
    "project:d",
    "project:e",
    "project:c",
    "project:b\n" + shared,
  ]);
  const restored = folderSequence(
    joinProjects([copies[1]!, project("e"), project("c"), project("d")]),
    moved!,
  );
  expect(restored.ranks.get("e")).toBe(2);
  expect(restored.ranks.get(shared)).toBe(4);
  expect(restored.sequence).toEqual(moved);
});

test("a folder that gains another copy saves its shared identity before either computer goes away", () => {
  const joinedOrder = folderSequence(joinProjects([...copies, project("c")]), [
    "project:a",
    "project:c",
  ]);
  expect(joinedOrder.corrected).toEqual([joined, "project:c"]);
  expect(joinedOrder.sequence).toEqual([joined, "project:c"]);
  const remaining = folderSequence(joinProjects([project("c"), copies[1]!]), joinedOrder.sequence);
  expect(remaining.ranks.get("123456789012/b")).toBe(0);
  expect(remaining.corrected).toBeNull();
});

test("a folder that gains a remote keeps its place on a device with only another clone", () => {
  const sharedKey = "example.test/team/work";
  const saved = [joined, "project:c"];
  const changed = folderSequence(joinProjects([{ ...copies[0]!, sharedKey }, project("c")]), saved);
  expect(changed.sequence).toEqual(["project:a\nshared:" + sharedKey, "project:c"]);
  expect(changed.corrected).toEqual(changed.sequence);
  const clone = folderSequence(
    joinProjects([project("c"), { ...copies[1]!, sharedKey }]),
    changed.sequence,
  );
  expect(clone.ranks.get(copies[1]!.id)).toBe(0);
  expect(clone.sequence).toEqual(changed.sequence);
  expect(clone.corrected).toBeNull();
});

test("new folders come last in one order on every device, and only a changed identity is a correction", () => {
  const named = [copies[0]!, { ...copies[1]!, name: "Atlas" }];
  const others = [project("m", "Maps"), project("b", "Book"), project("c")];
  const saved = ["project:c"];
  const here = folderSequence(joinProjects([...named, ...others]), saved);
  const there = folderSequence(joinProjects([...others, ...named.toReversed()]), saved);
  for (const { ranks, corrected } of [here, there]) {
    const places = ["c", shared, "b", "m"].map((id) => ranks.get(id));
    expect(places).toEqual([0, 1, 2, 3]);
    expect(corrected).toBeNull();
  }
});

test("manual captures the visible order, appends new folders by name and identity, and keeps renames still", () => {
  const initial = folderSequence(joinProjects([project("a"), project("z")]), []);
  const saved = initial.capture(["z", "a"]);
  expect(saved).toEqual(["project:z", "project:a"]);
  const more = folderSequence(
    joinProjects([
      project("g", "Notes"),
      project("c", "notes"),
      project("j", "Atlas"),
      { ...project("private"), withoutFolder: true },
      project("a"),
      project("z"),
    ]),
    saved,
  );
  expect(more.sequence).toEqual([...saved, "project:j", "project:c", "project:g"]);
  const renamed = folderSequence(
    joinProjects([project("g", "Aardvark"), project("z", "Zebra")]),
    more.sequence,
  );
  expect(renamed.ranks.get("g")).toBe(4);
  expect(renamed.move(["z", "g"], 1, 0)).toEqual([
    "project:g",
    "project:a",
    "project:j",
    "project:c",
    "project:z",
  ]);
  expect(renamed.move(["z", "g"], 0, 0)).toBeUndefined();
  expect(renamed.move(["z", "g"], 1, 2)).toBeUndefined();
});
