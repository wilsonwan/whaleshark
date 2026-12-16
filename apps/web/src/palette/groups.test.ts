import { expect, test } from "vite-plus/test";
import { limitGroups, sessionGroup } from "./groups";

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

test("Stop the agent comes last in the session's group, and alone it sends the group down", () => {
  const ids = (list: { id: string }[]) => list.map((command) => command.id);
  const all = sessionGroup([{ id: "session.stop" }, { id: "git.commit" }, { id: "settings.open" }]);
  expect(ids(all.commands)).toEqual(["git.commit", "session.stop"]);
  expect(all.first).toBe(true);
  const alone = sessionGroup([{ id: "session.stop" }]);
  expect(ids(alone.commands)).toEqual(["session.stop"]);
  expect(alone.first).toBe(false);
});
