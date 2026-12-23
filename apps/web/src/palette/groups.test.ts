import { expect, test } from "vite-plus/test";
import { limitGroups } from "./groups";

const more = (group: string, count: number) => `all ${count} ${group}`;

test("a group past the limit shows the first ones and a row for all of them", () => {
  const groups = [
    { value: "Commands", items: [1, 2, 3] },
    { value: "Sessions", items: [1, 2, 3, 4] },
  ];
  expect(limitGroups(groups, new Set(), more, 3)).toEqual([
    { value: "Commands", items: [1, 2, 3] },
    { value: "Sessions", items: [1, 2, 3, "all 4 Sessions"] },
  ]);
});

test("an expanded group shows every item", () => {
  const groups = [{ value: "Sessions", items: [1, 2, 3, 4, 5, 6] }];
  expect(limitGroups(groups, new Set(["Sessions"]), more)).toEqual(groups);
});
