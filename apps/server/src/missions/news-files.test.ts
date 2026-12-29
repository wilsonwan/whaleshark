import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  errorCode,
  type FileChange,
  maxNewsFiles,
  missionNewsSchema,
  type TimelineItem,
} from "@whaleshark/protocol";
import { Files } from "../files-methods.ts";
import { useHarness } from "../files-test-support.ts";
import { MethodError } from "../method-error.ts";
import { newsQuietMs } from "./hold.ts";
import { NewsFiles, newsFilesMs, type ToldSession } from "./news-files.ts";
import { begin, type Harness, question, settle, setup } from "./test-missions.ts";

type Status = Extract<TimelineItem, { kind: "tool" }>["status"];

const change = (kind: FileChange["change"], path: string, oldPath?: string): FileChange => ({
  change: kind,
  path,
  ...(oldPath !== undefined && { oldPath }),
  binary: false,
  hunks: [],
  linesOmitted: 0,
});
const added = (path: string) => change("added", path);
const modified = (path: string) => change("modified", path);

const editItem = (changes: FileChange[], status: Status = "done") => ({
  kind: "tool" as const,
  tool: { kind: "edit" as const, changes, changesOmitted: 0 },
  status,
  duration: 1,
});

let clockTime = 0;
/** A timeline with an item for each of the steps and one after them, the newest first. */
function timeline(...turns: FileChange[][][]): TimelineItem[] {
  let seq = 0;
  const envelope = () => ({ id: `i${++seq}`, seq, rev: seq, time: ++clockTime });
  return turns
    .flatMap((steps): TimelineItem[] => [
      ...steps.map((changes) => ({ ...envelope(), ...editItem(changes) })),
      {
        ...envelope(),
        kind: "agent",
        author: "Tester",
        model: null,
        text: "There.",
        streaming: false,
      },
    ])
    .reverse();
}

const harness = useHarness();
const threadId = (at: number) => String(at).padStart(22, "A");
const mention = (at: number) => ({ id: threadId(at), session: `s${at}`, title: `Thread ${at}` });

function reader(folders: Record<string, string> = { s1: "." }) {
  const h = harness({ clock: "fake" });
  for (const [session, folder] of Object.entries(folders))
    h.folders.set(session, folder === "." ? h.project : h.mkdir(folder));
  const files = new NewsFiles({
    files: h.files,
    folder: async (session) => h.folders.get(session)!,
    clock: h.clock,
    log: (line) => h.logs.push(line),
  });
  const find = async (
    sessions: Record<string, TimelineItem[]>,
    {
      told = {},
      isShown = () => true,
    }: Partial<{
      told: Record<string, number>;
      isShown: (path: string) => boolean;
    }> = {},
  ) =>
    files.find(
      Object.entries(sessions).map(([session, items]) => ({ session, items, told: told[session] })),
      isShown,
    );
  const toldOf = (...at: number[]): ToldSession[] =>
    at.map((at) => ({ session: `s${at}`, thread: threadId(at) }));
  /** The files as `change path`, of one thread. */
  const names = async (items: TimelineItem[], options?: Parameters<typeof find>[1]) =>
    (await find({ s1: items }, options))
      ?.of(toldOf(1), [mention(1)])
      .files?.map(({ change, path }) => `${change} ${path}`) ?? [];
  return { h, find, names, toldOf };
}

test("names what was made first, then what was changed, each in the order of its first touch", async () => {
  const { h, find, names, toldOf } = reader();
  for (const path of ["old.txt", "page.html", "src/new.ts"]) h.write(path, "words");
  h.write("picture.dat", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
  const items = timeline([
    [modified("old.txt")],
    [added("page.html"), added("src/new.ts")],
    [modified("page.html")],
    [added("picture.dat")],
  ]);
  expect(await names(items)).toEqual([
    "added page.html",
    "added src/new.ts",
    "added picture.dat",
    "modified old.txt",
  ]);
  const news = (await find({ s1: items }))!.of(toldOf(1), [mention(1)]);
  expect(news.files!.map(({ mediaType, size }) => [mediaType, size])).toEqual([
    ["text/html", 5],
    ["text/plain", 5],
    ["image/png", 9],
    ["text/plain", 5],
  ]);
  expect(news).not.toHaveProperty("moreFiles");
  expect(
    missionNewsSchema.parse({ reported: 1, merged: 0, decided: 0, threads: [mention(1)], ...news }),
  ).toMatchObject(news);
});

test.each<{ name: string; steps: FileChange[][]; there: string[]; told: string[] }>([
  {
    name: "a renamed file counts by its new path",
    steps: [[added("a.txt")], [change("renamed", "b.txt", "a.txt")], [modified("b.txt")]],
    there: ["b.txt"],
    told: ["added b.txt"],
  },
  {
    name: "a file from before stays a changed one under its new name",
    steps: [[change("renamed", "b.txt", "a.txt")]],
    there: ["b.txt"],
    told: ["modified b.txt"],
  },
  {
    name: "a deleted file is left out, also when it is there again",
    steps: [[added("a.txt")], [change("deleted", "a.txt")]],
    there: ["a.txt"],
    told: [],
  },
  {
    name: "a file from before that is written anew is a changed one",
    steps: [[modified("a.txt")], [change("deleted", "a.txt")], [added("a.txt")]],
    there: ["a.txt"],
    told: ["modified a.txt"],
  },
  {
    name: "a file that is gone is left out",
    steps: [[added("a.txt"), added("gone.txt")]],
    there: ["a.txt"],
    told: ["added a.txt"],
  },
  {
    name: "paths with backslashes and dots are brought into the folder",
    steps: [[added("src\\deep\\a.txt"), added("./b.txt"), modified("src/deep/../deep/a.txt")]],
    there: ["src/deep/a.txt", "b.txt"],
    told: ["added src/deep/a.txt", "added b.txt"],
  },
  {
    name: "what is outside of the folder or in a Git folder is left out",
    steps: [[added("../out.txt"), added("/etc/hostname"), added(".git/config"), added("a.txt")]],
    there: ["a.txt", ".git/config", "../out.txt"],
    told: ["added a.txt"],
  },
  {
    name: "a file that Git ignores counts",
    steps: [[added("dist/a.txt")]],
    there: ["dist/a.txt", ".gitignore"],
    told: ["added dist/a.txt"],
  },
  {
    name: "a very long path is left out",
    steps: [[added(`${"long/".repeat(200)}a.txt`)]],
    there: [`${"long/".repeat(200)}a.txt`],
    told: [],
  },
])("$name", async ({ steps, there, told }) => {
  const { h, names } = reader();
  for (const path of there) h.write(path, "dist\n");
  expect(await names(timeline(steps))).toEqual(told);
});

test("a full path inside the folder is the same file as a relative one", async () => {
  const { h, names } = reader();
  h.write("a.txt", "a");
  expect(await names(timeline([[added(join(h.project, "a.txt"))], [modified("a.txt")]]))).toEqual([
    "added a.txt",
  ]);
});

test("edits that failed, were declined or still run do not count", async () => {
  const { h, names } = reader();
  for (const path of ["a.txt", "b.txt", "c.txt", "d.txt"]) h.write(path, "a");
  const items = timeline(["a.txt", "b.txt", "c.txt", "d.txt"].map((path) => [added(path)]));
  Object.assign(items.at(-2)!, { status: "failed" });
  Object.assign(items.at(-3)!, { status: "declined" });
  Object.assign(items.at(-4)!, { status: "running" });
  expect(await names(items)).toEqual(["added a.txt"]);
});

test("after a place only what came later counts", async () => {
  const { h, find, names, toldOf } = reader();
  for (const path of ["a.txt", "b.txt"]) h.write(path, "a");
  const items = timeline([[added("a.txt")], [added("b.txt")]], [[modified("a.txt")]]);
  const first = await find({ s1: items.slice(2) });
  expect(first!.places(toldOf(1))).toEqual({ s1: 3 });
  expect(await names(items, { told: { s1: 3 } })).toEqual(["modified a.txt"]);
  expect((await find({ s1: items }))!.places(toldOf(1))).toEqual({ s1: 5 });
  expect((await find({ s1: items }))!.places([])).toEqual({});
});

test("two threads in one folder: a file stands once, for the one that touched it last", async () => {
  const { h, find, toldOf } = reader({ s1: ".", s2: "." });
  for (const path of ["both.txt", "one.txt"]) h.write(path, "a");
  const sessions = {
    s1: timeline([[added("both.txt")], [added("one.txt")]]),
    s2: timeline([[modified("both.txt")]]),
  };
  const found = (await find(sessions))!;
  const files = (threads: number[], told = threads) =>
    found
      .of(toldOf(...told), threads.map(mention))
      .files?.map(({ thread, session, path, change }) => [thread, session, change, path]);
  expect(files([1, 2])).toEqual([
    [threadId(1), "s1", "added", "one.txt"],
    [threadId(2), "s2", "added", "both.txt"],
  ]);
  expect(files([2, 1])!.map(([, session]) => session)).toEqual(["s2", "s1"]);
  expect(files([1])).toHaveLength(2);
  expect(files([2])).toEqual([[threadId(2), "s2", "modified", "both.txt"]]);
});

test("two threads in folders of their own each have their file", async () => {
  const { h, find, toldOf } = reader({ s1: "tree-one", s2: "tree-two" });
  h.write("tree-one/a.txt", "one");
  h.write("tree-two/a.txt", "second");
  const found = await find({
    s1: timeline([[added("a.txt")]]),
    s2: timeline([[modified("a.txt")]]),
  });
  expect(found!.of(toldOf(1, 2), [mention(1), mention(2)]).files).toMatchObject([
    { session: "s1", path: "a.txt", change: "added", size: 3 },
    { session: "s2", path: "a.txt", change: "modified", size: 6 },
  ]);
});

test("of many files the first are named and the others counted", async () => {
  const { h, find, toldOf } = reader();
  const paths = Array.from({ length: 25 }, (_, at) => `file-${at}.txt`);
  for (const path of paths) h.write(path, "a");
  const news = (await find({ s1: timeline([paths.map(added)]) }))!.of(toldOf(1), [mention(1)]);
  expect(news.files!.map(({ path }) => path)).toEqual(paths.slice(0, maxNewsFiles));
  expect(news.moreFiles).toBe(5);
});

test("a path that may not be shown is left out", async () => {
  const { h, names } = reader();
  for (const path of ["a.txt", "secret.txt"]) h.write(path, "a");
  const items = timeline([[added("a.txt"), added("secret.txt")]]);
  expect(await names(items, { isShown: (path) => !path.includes("secret") })).toEqual([
    "added a.txt",
  ]);
});

test("reading that takes too long or finds no place gives nothing at all", async () => {
  const { h, find } = reader();
  h.write("a.txt", "a");
  const items = timeline([[added("a.txt")]]);
  const media = vi.spyOn(h.files, "media").mockReturnValue(new Promise(() => {}));
  const late = find({ s1: items });
  await settle();
  h.fakeClock!.advance(newsFilesMs);
  expect(await late).toBeUndefined();
  media.mockRejectedValue(new MethodError(errorCode.filesBusy, "Later."));
  expect(await find({ s1: items })).toBeUndefined();
  media.mockRejectedValue(new Error("The disk is gone."));
  expect(await find({ s1: items })).toBeUndefined();
  expect(h.logs).toHaveLength(3);
  expect(h.fakeClock!.pending).toBe(0);
});

test("a folder that is gone says nothing about the thread, and its place stays", async () => {
  const { h, find, toldOf } = reader({ s1: "one", s2: "two" });
  h.write("two/a.txt", "a");
  const files = new NewsFiles({
    files: h.files,
    folder: async (session) => {
      if (session === "s1") throw new MethodError(errorCode.notFound, "It is gone.");
      return h.folders.get(session)!;
    },
    clock: h.clock,
    log: () => {},
  });
  const ended = ["s1", "s2"].map((session) => ({
    session,
    items: timeline([[added("a.txt")]]),
    told: undefined,
  }));
  const found = (await files.find(ended, () => true))!;
  expect(found.places(toldOf(1, 2))).toEqual({ s2: 2 });
  expect(found.of(toldOf(1, 2), [mention(1), mention(2)]).files).toHaveLength(1);
  expect(await find({})).toBeUndefined();
});

function inProject(options: Parameters<typeof setup>[0] = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ws-news-files-")));
  onTestFinished(() => rmSync(root, { recursive: true }));
  const folder = join(root, "project");
  mkdirSync(folder);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const h = setup({ folder, dataDir: join(root, "data"), ...options });
  return { h, folder, write };
}

let steps = 0;
const edit = (h: Harness, session: string, ...changes: FileChange[]) =>
  h.report(session, {
    type: "item-added",
    key: `edit-${++steps}`,
    content: editItem(changes),
  });

const toldFiles = (h: Harness, chief: string) =>
  h
    .chat(chief)
    .flatMap(({ news }) =>
      news?.threads ? [news.files?.map(({ change, path }) => `${change} ${path}`)] : [],
    );

async function told(h: Harness, chief: string, count: number, wait = newsQuietMs) {
  await h.wake(wait);
  await vi.waitFor(() => expect(toldFiles(h, chief)).toHaveLength(count));
  await settle();
  return toldFiles(h, chief).at(-1);
}

async function threads(h: Harness, count: number) {
  const { chief } = await begin(h);
  const sessions: string[] = [];
  for (let at = 0; at < count; at++) {
    const { session } = await h.result<{ session: { id: string } }>(
      "mission_start_session",
      { title: `Thread ${at}`, text: "Go" },
      chief,
    );
    await settle();
    sessions.push(session.id);
  }
  await h.end(chief);
  return { chief, sessions };
}

test("the news names the files of the threads that ended, and a follow-up only what is new", async () => {
  const { h, write } = inProject();
  const { chief, sessions } = await threads(h, 2);
  write("strings.txt", "strings");
  write("cups.html", "<h1>Cups</h1>");
  edit(h, sessions[0]!, added("strings.txt"));
  await h.end(sessions[0]!);
  edit(h, sessions[1]!, added("cups.html"));
  await h.end(sessions[1]!);
  expect(await told(h, chief, 1)).toEqual(["added strings.txt", "added cups.html"]);
  await h.end(chief, "Both are there.");
  await h.ask("sessions.send", { session: sessions[1]!, text: "Blue" });
  await settle();
  edit(h, sessions[1]!, modified("cups.html"));
  await h.end(sessions[1]!);
  expect(await told(h, chief, 2)).toEqual(["modified cups.html"]);
  await h.end(chief);
  await h.ask("sessions.send", { session: sessions[1]!, text: "Thanks" });
  await h.end(sessions[1]!);
  expect(await told(h, chief, 3)).toBeUndefined();
});

test("after a turn that failed the same files are told again", async () => {
  const { h, write } = inProject();
  const { chief, sessions } = await threads(h, 1);
  write("a.txt", "a");
  edit(h, sessions[0]!, added("a.txt"));
  await h.end(sessions[0]!);
  expect(await told(h, chief, 1)).toEqual(["added a.txt"]);
  h.report(chief, { type: "turn-ended", outcome: "failed", error: "No connection" });
  await settle();
  expect(await told(h, chief, 2, 5 * 60_000)).toEqual(["added a.txt"]);
  await h.end(chief);
  await h.ask("sessions.send", { session: sessions[0]!, text: "Thanks" });
  await h.end(sessions[0]!);
  expect(await told(h, chief, 3)).toBeUndefined();
});

test("a restart in between keeps what was told, and what was not", async () => {
  const { h, write, folder } = inProject();
  const { chief, sessions } = await threads(h, 1);
  const [session] = sessions as [string];
  h.report(chief, { type: "reference", reference: "chief" });
  h.report(session, { type: "reference", reference: "thread" });
  write("a.txt", "a");
  write("b.txt", "b");
  edit(h, session, added("a.txt"));
  await h.end(session);
  await told(h, chief, 1);
  await h.end(chief);
  await h.ask("sessions.send", { session, text: "More" });
  await settle();
  edit(h, session, added("b.txt"));
  await h.end(session);
  const after = setup({ db: h.db, folder });
  expect(await told(after, chief, 2)).toEqual(["added b.txt"]);
});

test("a word or a question of a thread that works brings no files", async () => {
  const { h, write } = inProject();
  const { chief, sessions } = await threads(h, 1);
  const [session] = sessions as [string];
  write("a.txt", "a");
  edit(h, session, added("a.txt"));
  await h.result("mission_tell", { text: "It goes well" }, session);
  expect(await told(h, chief, 1)).toBeUndefined();
  await h.end(chief);
  h.report(session, { type: "request", key: "q", details: question });
  await settle();
  expect(await told(h, chief, 2)).toBeUndefined();
  await h.end(chief);
  h.sessions.answer({
    session,
    request: h.data(session).request!.id,
    answer: { kind: "question", answers: null },
  });
  await h.end(session);
  expect(await told(h, chief, 3)).toEqual(["added a.txt"]);
});

test("files that take too long do not hold the news up, and come with the next one", async () => {
  const { h, write } = inProject();
  const { chief, sessions } = await threads(h, 1);
  const [session] = sessions as [string];
  write("a.txt", "a");
  edit(h, session, added("a.txt"));
  await h.end(session);
  const media = vi.spyOn(Files.prototype, "media").mockReturnValue(new Promise(() => {}));
  onTestFinished(() => media.mockRestore());
  await h.wake(newsQuietMs);
  await vi.waitFor(() => expect(media).toHaveBeenCalled());
  expect(await told(h, chief, 1, newsFilesMs)).toBeUndefined();
  media.mockRestore();
  await h.end(chief);
  await h.ask("sessions.send", { session, text: "More" });
  await h.end(session);
  expect(await told(h, chief, 2)).toEqual(["added a.txt"]);
});

test("a project that is paused while its files are read is told after the pause", async () => {
  const { h, write } = inProject();
  const { chief, sessions } = await threads(h, 1);
  const [session] = sessions as [string];
  const { id } = h.data(chief).mission!;
  write("a.txt", "a");
  edit(h, session, added("a.txt"));
  await h.end(session);
  await h.wake(newsQuietMs - 1);
  h.clock.advance(1);
  await h.ask("missions.pause", { id, paused: true });
  await h.wake(60_000);
  expect(toldFiles(h, chief)).toEqual([]);
});
