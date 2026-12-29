import { expect, test } from "vite-plus/test";
import { entityKinds, type MissionThread } from "./directory.ts";
import { missionExamples } from "./examples.ts";
import {
  defaultMissionNotices,
  missionAskSchema,
  missionLimits,
  missionMethods,
  missionNoticeLevels,
  missionPartSchema,
  missionSchema,
  partHasRun,
  threadPieces,
  withThreadTitles,
} from "./missions.ts";

const [{ mission }] = missionExamples["missions.create"].result;
const { id } = mission;
const update = (params: object) =>
  missionMethods["missions.update"].params.safeParse({ id, ...params }).success;

test("a new project names how many files the app will add, and the answer does not", () => {
  const { params, result } = missionMethods["missions.create"];
  const [given] = missionExamples["missions.create"].params;
  const accepts = (files: unknown) => params.safeParse({ ...given, files }).success;
  for (const files of [undefined, 1, missionLimits.library]) expect(accepts(files)).toBe(true);
  for (const files of [0, missionLimits.library + 1, 1.5, "1"]) expect(accepts(files)).toBe(false);
  const answer = { mission: { ...mission, files: 3 } };
  expect(result.parse(answer).mission).not.toHaveProperty("files");
});

test("a part can report that its conversation went with a folder", () => {
  const [part] = missionExamples["missions.get"].result[0].parts;
  const gone = { ...part, session: null, deletedWithFolder: true };
  expect(missionPartSchema.parse(gone)).toEqual(gone);
  expect(missionPartSchema.parse(part)).toEqual(part);
  expect(
    missionPartSchema.parse({ ...gone, deletedWithFolder: "unknown" }).deletedWithFolder,
  ).toBeUndefined();
  expect(["working", "checking", "done", "next", "future"].filter(partHasRun)).toEqual([
    "working",
    "checking",
    "done",
  ]);
});

test("a part can distinguish a real start from a saved note", () => {
  const [part] = missionExamples["missions.get"].result[0].parts;
  const waiting = { ...part, session: null, state: "working", note: "Getting started" };
  for (const starting of [true, false])
    expect(missionPartSchema.parse({ ...waiting, starting }).starting).toBe(starting);
  expect(missionPartSchema.parse(waiting).starting).toBeUndefined();
});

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

test("a start names 1 to 20 threads, each once", () => {
  const { params } = missionMethods["missions.startThreads"];
  const named = (count: number) =>
    Array.from({ length: count }, (_, index) => String(index).padStart(22, "t"));
  const accepts = (threads: string[]) => params.safeParse({ id, threads }).success;
  expect(accepts(named(1))).toBe(true);
  expect(accepts(named(missionLimits.starts))).toBe(true);
  expect(accepts(named(missionLimits.starts + 1))).toBe(false);
  expect(accepts([])).toBe(false);
  expect(accepts([...named(1), ...named(1)])).toBe(false);
});

const folderAsk = {
  id: "a".repeat(22),
  kind: "folder",
  text: "May the thread “Tea” work in this folder? /srv/tea",
  choices: ["Allow once", "No"],
  blocks: true,
  part: null,
  session: null,
  item: null,
  at: 1,
};
const place = { path: "/srv/tea", git: true };
const folder = { title: "Tea", starts: true, places: [place], worktree: true };

test("an ask for a folder names one to five of them", () => {
  const read = (folder: unknown) => missionAskSchema.parse({ ...folderAsk, folder }).folder;
  expect(read(folder)).toEqual(folder);
  expect(read({ ...folder, places: Array(5).fill(place) })?.places).toHaveLength(5);
  expect(missionAskSchema.parse(folderAsk)).not.toHaveProperty("folder");
});

test("an ask for a folder that cannot be read is a plain question", () => {
  for (const broken of [
    null,
    { ...folder, places: [] },
    { ...folder, places: Array(6).fill(place) },
    { ...folder, places: [{ path: "/srv/tea" }] },
    { ...folder, title: "Tea\n" },
    { ...folder, starts: "yes" },
  ])
    expect(missionAskSchema.parse({ ...folderAsk, folder: broken })).toMatchObject({
      text: folderAsk.text,
      choices: ["Allow once", "No"],
      folder: undefined,
    });
});

test("an answer has a text or a folder, never both", () => {
  const { params } = missionMethods["missions.answer"];
  const accepts = (answer: object) =>
    params.safeParse({ id, ask: folderAsk.id, ...answer }).success;
  expect(accepts({})).toBe(true);
  expect(accepts({ text: "No" })).toBe(true);
  expect(accepts({ folder: { path: null } })).toBe(true);
  expect(accepts({ folder: { path: "/srv/tea", worktree: false } })).toBe(true);
  expect(accepts({ folder: {} })).toBe(false);
  expect(accepts({ text: "Allow once", folder: { path: "/srv/tea" } })).toBe(false);
});

test("a changed task has 1 to 4,000 characters and is not blank", () => {
  const { params } = missionMethods["missions.changeTask"];
  const accepts = (task: string, more: object = {}) =>
    params.safeParse({ id, thread: "t".repeat(22), task, ...more }).success;
  expect(accepts("𝄞".repeat(4000))).toBe(true);
  expect(accepts("Go", { ifUnchanged: "" })).toBe(true);
  for (const task of ["", " \n", "𝄞".repeat(4001)]) expect(accepts(task)).toBe(false);
});

test("a suggestion keeps what this version knows of it", () => {
  const { suggestion: _, ...thread } = entityKinds["mission-thread"].data.parse(
    missionExamples["missions.threads"].result[0].threads[0],
  ) as MissionThread;
  const read = (suggestion: unknown) =>
    entityKinds["mission-thread"].data.safeParse({ ...thread, suggestion });
  const known = { card: "item-1", starting: true, failed: true };
  expect(read({ ...known, later: 1 }).data).toEqual({ ...thread, suggestion: known });
  expect(read({ card: null }).data).toEqual({ ...thread, suggestion: { card: null } });
  expect(read({}).success).toBe(false);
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
  const uncounted = { ...row, hasAsks: true };
  expect(entityKinds.mission.data.parse(uncounted)).toEqual(uncounted);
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

test("undoing a change of the rules names the project and the change", () => {
  const { params, result } = missionMethods["missions.undoRules"];
  const change = "Rb7Nd2Fg9Hk4Jm6Lp8Qs3T";
  expect(params.parse({ id, change })).toEqual({ id, change });
  for (const bad of [{ id }, { change }, { id, change: "last" }, { id: "", change }])
    expect(params.safeParse(bad).success).toBe(false);
  expect(result.parse({ mission })).toEqual({ mission });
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

test("a text is cut where the links to threads in it begin and end", () => {
  const thread = "766izfh9qBxFkaLASMFc1w";
  const words = (text: string) => ({ text, address: null });
  for (const [text, pieces] of [
    ["", []],
    ["Nothing [here](https://example.com)", [words("Nothing [here](https://example.com)")]],
    [
      String.raw`See [Old \[one\]](thread:${thread}), [Two](thread:short)[Three](thread:)!`,
      [
        words("See "),
        { text: "Old [one]", address: thread },
        words(", "),
        { text: "Two", address: "short" },
        { text: "Three", address: "" },
        words("!"),
      ],
    ],
  ] as const) {
    expect(threadPieces(text)).toEqual(pieces);
    expect(pieces.map((piece) => piece.text).join("")).toBe(withThreadTitles(text));
  }
});

test("whether a mission takes messages of others can be changed, and is absent from an older server", () => {
  expect(update({ projectMessages: false })).toBe(true);
  expect(update({ projectMessages: true, ifUnchanged: { projectMessages: false } })).toBe(true);
  expect(update({ projectMessages: "no" })).toBe(false);
  expect(update({ title: "Shop", ifUnchanged: { projectMessages: true } })).toBe(false);
  const { projectMessages, ...older } = mission;
  expect(projectMessages).toBe(true);
  expect(missionSchema.parse(older)).toEqual(older);
});
