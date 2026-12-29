import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { missionExamples } from "./examples.ts";
import {
  defaultMissionNotices,
  missionMethods,
  missionNoticeLevels,
  missionSchema,
  withThreadTitles,
} from "./missions.ts";

const [{ mission }] = missionExamples["missions.create"].result;
const { id } = mission;
const update = (params: object) =>
  missionMethods["missions.update"].params.safeParse({ id, ...params }).success;

test("a change of a thread says one thing", () => {
  const { params } = missionMethods["missions.changeThread"];
  const thread = { id: "m".repeat(22), thread: "t".repeat(22) };
  const accepts = (edit: object) => params.safeParse({ ...thread, ...edit }).success;
  for (const value of [true, false]) {
    expect(accepts({ resolved: value })).toBe(true);
    expect(accepts({ dismissed: value })).toBe(true);
    expect(accepts({ resolved: value, dismissed: true })).toBe(false);
  }
  expect(accepts({})).toBe(false);
  expect(accepts({ thread: "t", resolved: true })).toBe(false);
});

test("a level is one of the five words, alone or against what it was", () => {
  expect(missionNoticeLevels).toContain(defaultMissionNotices);
  for (const notify of missionNoticeLevels) {
    expect(update({ notify })).toBe(true);
    expect(update({ notify, ifUnchanged: { notify: defaultMissionNotices } })).toBe(true);
  }
  expect(update({ notify: "at-night" })).toBe(false);
  expect(update({ notify: "all", ifUnchanged: { notify: "at-night" } })).toBe(false);
  expect(update({ title: "Shop", ifUnchanged: { notify: "all" } })).toBe(false);
});

test("a new mission takes no level", () => {
  const [params] = missionExamples["missions.create"].params;
  const { data } = missionMethods["missions.create"].params.safeParse({ ...params, notify: "all" });
  expect(data).not.toHaveProperty("notify");
});

test("results and the directory may have a word of a later server, or none", () => {
  const row = {
    title: mission.title,
    icon: "",
    state: "working",
    session: null,
    done: 0,
    total: 0,
    needsYou: 0,
    newDecisions: 0,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
  };
  const { notify: _, ...older } = mission;
  expect(missionSchema.parse(older)).toEqual(older);
  expect(entityKinds.mission.data.parse(row)).toEqual(row);
  for (const [notify, isRead] of [
    ["at-night", true],
    ["At night", false],
    ["", false],
    ["a".repeat(33), false],
  ] as const) {
    expect(missionSchema.safeParse({ ...mission, notify }).success).toBe(isRead);
    expect(entityKinds.mission.data.safeParse({ ...row, notify }).success).toBe(isRead);
  }
});

test("a link to a thread is reduced to its title, and other links stay", () => {
  const to = "(thread:766izfh9qBxFkaLASMFc1w)";
  for (const [text, words] of [
    [
      `The thread [Order form]${to} (session s1) ended.`,
      "The thread Order form (session s1) ended.",
    ],
    [String.raw`[A \[b\] \\ c\](d]${to}, [Two]${to}`, String.raw`A [b] \ c](d, Two`],
    [`[One [two]]${to}`, "One [two]"],
    ["[Order form](https://example.com) and [x] (thread:a)", undefined],
  ] as const)
    expect(withThreadTitles(text)).toBe(words ?? text);
});
