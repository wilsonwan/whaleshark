import { expect, test } from "vite-plus/test";
import { withChangedEntries } from "./changed-entries.ts";

const merge = (now: string[], sent: string[], changed: string[]) =>
  withChangedEntries(now, sent, changed, (entry) => entry.split("=")[0]!);

test.each([
  ["a changed entry keeps its place", ["a=1", "b=1", "c=1"], ["a=1", "b=2"], ["b"], "a=1 b=2 c=1"],
  [
    "an entry the app did not name stays as it is",
    ["a=2", "b=1"],
    ["a=1", "b=2"],
    ["b"],
    "a=2 b=2",
  ],
  ["an entry the app did not know stays", ["a=1", "new=1"], ["a=2"], ["a"], "a=2 new=1"],
  ["a named entry that is not sent is removed", ["a=1", "b=1"], ["a=1"], ["b"], "a=1"],
  ["an entry removed meanwhile stays removed", ["b=1"], ["a=1", "b=2"], ["b"], "b=2"],
  ["a changed entry that was removed meanwhile is back", [], ["a=2"], ["a"], "a=2"],
  [
    "a renamed entry keeps its place",
    ["a=1", "b=1", "c=1"],
    ["a=1", "d=1", "c=1"],
    ["b", "d"],
    "a=1 d=1 c=1",
  ],
  [
    "new entries follow the ones before them",
    ["a=1", "new=1"],
    ["a=1", "b=1", "c=1"],
    ["b", "c"],
    "a=1 b=1 c=1 new=1",
  ],
  ["a new first entry comes first", ["b=1"], ["a=1", "b=1"], ["a"], "a=1 b=1"],
])("%s", (_, now, sent, changed, expected) => {
  expect(merge(now, sent, changed).join(" ")).toBe(expected);
});
