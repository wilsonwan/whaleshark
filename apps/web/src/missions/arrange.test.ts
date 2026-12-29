import { expect, test } from "vite-plus/test";
import { listedProject } from "../test/listed-project";
import { cardOrder, heldOrder, isNamedLike } from "./arrange";
import type { ListSort } from "./list-view";

const some = [
  listedProject("Shop 10", { createdAt: 1, active: 5 }),
  listedProject("shop 9", { createdAt: 3, active: 5 }),
  listedProject("Älteres", { createdAt: 2, active: 9 }),
  listedProject("Zoo", { createdAt: 4, active: 1, archivedAt: 1 }),
];
const pinned = (names: readonly string[]) =>
  some.map((project) => (names.includes(project.key) ? { ...project, pinnedAt: 1 } : project));

test.each<[string, readonly string[], ListSort, boolean, string[], string[]]>([
  ["none is pinned", [], "active", true, [], ["Älteres", "shop 9", "Shop 10", "Zoo"]],
  ["one is pinned", ["shop 9"], "active", true, ["shop 9"], ["Älteres", "Shop 10", "Zoo"]],
  [
    "all are pinned",
    ["Shop 10", "shop 9", "Älteres", "Zoo"],
    "created",
    true,
    ["Zoo", "shop 9", "Älteres", "Shop 10"],
    [],
  ],
  ["names are sorted", ["Zoo"], "name", true, ["Zoo"], ["Älteres", "shop 9", "Shop 10"]],
  ["archived ones are hidden", [], "created", false, [], ["shop 9", "Älteres", "Shop 10"]],
])("the cards when %s", (_, names, sort, archived, first, others) => {
  expect(cardOrder(pinned(names), { sort, archived })).toEqual({ pinned: first, others });
});

test("projects with the same time and name keep one order", () => {
  const twins = ["b", "a"].map((key) => ({ ...listedProject("Twin"), key }));
  const view = { sort: "active", archived: true } as const;
  expect(cardOrder(twins, view).others).toEqual(["a", "b"]);
  expect(cardOrder(twins.toReversed(), view).others).toEqual(["a", "b"]);
});

test("a held order keeps places, drops what is gone and puts what is new at the end", () => {
  const before = { pinned: ["a", "b"], others: ["c", "d"] };
  const now = { pinned: ["new", "d"], others: ["a", "c"] };
  expect(heldOrder(before, now)).toEqual({ pinned: ["a"], others: ["c", "d", "new"] });
});

test.each([
  ["Café in the park", " CAFE", true],
  ["Cafe", "café", true],
  ["Garden", "", true],
  ["Garden", "shop", false],
])("“%s” for the search “%s”", (title, text, expected) => {
  expect(isNamedLike(title, text)).toBe(expected);
});
