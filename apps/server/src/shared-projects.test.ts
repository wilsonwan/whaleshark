import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  folderKey,
  letterIcon,
  nextStamp,
  serverSettingName,
  type ProjectList,
  type SavedSetting,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test } from "vite-plus/test";
import { Directory } from "./directory.ts";
import type { RunGit } from "./git-run.ts";
import type { Call } from "./methods.ts";
import { Projects } from "./projects.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { SharedProjects } from "./shared-projects.ts";
import { memoryDatabase } from "./test-connection.ts";
import type { SessionClock } from "./timeline.ts";

const start = 1_790_000_000_000;
const minute = 60_000;
let now = start;
const clock: SessionClock = {
  now: () => now++,
  setTimeout: () => 0,
  clearTimeout: () => {},
};
const atlas = "github.com/acme/atlas";

function computer() {
  const root = mkdtempSync(join(tmpdir(), "whaleshark-shared-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const origins = new Map<string, string>();
  const runGit = (({ cwd }: { cwd: string }) => {
    const origin = origins.get(cwd);
    return Promise.resolve({
      code: origin === undefined ? 128 : 0,
      stdout: Buffer.from(origin ? `origin\t${origin} (fetch)\norigin\t${origin} (push)\n` : ""),
      stderr: "",
    });
  }) as unknown as RunGit;
  const db = memoryDatabase();
  const log = () => {};
  const directory = new Directory();
  const saved = new SavedSettings(db, () => clock.now());
  const make = () => {
    const projects = new Projects({ db, directory, log, limit: 100, defaultTrust: () => "ask" });
    projects.load();
    const shared = new SharedProjects({ projects, saved, db, runGit, clock, log });
    shared.start();
    return { projects, shared };
  };
  let { projects, shared } = make();
  const connection = { transfers: {}, subscribe: () => {}, sendEvent: () => {} };
  const kept = () =>
    (
      saved.handlers["savedSettings.subscribe"]({}, connection as unknown as Call) as {
        settings: SavedSetting[];
      }
    ).settings;
  return {
    get shared() {
      return shared;
    },
    kept,
    restart: () => {
      ({ projects, shared } = make());
      return shared.ready();
    },
    put: (settings: SavedSetting[]) =>
      void saved.handlers["savedSettings.put"]({ settings }, { transfers: {} } as Call),
    value: (list: ProjectList, key: string) =>
      kept().find(({ name }) => name === serverSettingName(list, key))?.value,
    async add(path: string, origin?: string, defaults?: object) {
      const real = join(root, path);
      mkdirSync(real, { recursive: true });
      if (defaults) writeFileSync(join(real, "whaleshark.json"), JSON.stringify(defaults));
      if (origin !== undefined) origins.set(real, origin);
      const { id } = projects.add(real);
      await shared.ready();
      return id;
    },
    async relocate(id: string, path: string) {
      const real = join(root, path);
      mkdirSync(real);
      projects.relocate(id, real, "null");
      await shared.relocated(id);
    },
    setOrigin: (path: string, origin: string) => origins.set(join(root, path), origin),
    forget: (id: string) => projects.forget(id),
    project: (id: string) => projects.get(id)!,
    startsInWorktree: (id: string) => projects.worktreeSettings(id).worktreeByDefault,
    usedAt: (id: string, at: number) =>
      db
        .prepare(
          "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', '', 'idle', ?, ?, 1)",
        )
        .run(crypto.randomUUID(), id, at, at),
    /** As an earlier server did, that shares nothing. */
    renameAlone: (id: string, name: string) => projects.rename(id, name),
    entity: (id: string) => directory.get("project", id)?.data,
  };
}
type Computer = ReturnType<typeof computer>;

/** What an app connected to all of them does. */
function carry(...computers: Computer[]) {
  for (const from of computers) for (const to of computers) if (from !== to) to.put(from.kept());
}

test("a clone over HTTPS and one over SSH are one project, and the address tells no secret", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("work/atlas", "https://ada:s3cret@github.com/Acme/Atlas.git");
  const there = await laptop.add("atlas-app", "git@github.com:acme/atlas");
  expect(office.entity(here)).toMatchObject({
    sharedKey: atlas,
    address: "https://github.com/Acme/Atlas.git",
  });
  expect(laptop.entity(there)).toMatchObject({
    sharedKey: atlas,
    address: "git@github.com:acme/atlas",
  });
  expect(JSON.stringify(office.entity(here))).not.toContain("s3cret");
});

test("a new name counts on every computer that has the project, also on one that was off", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  await office.shared.rename({ id: here, name: "Atlas maps" });
  expect(laptop.project(there).name).toBe("atlas");
  carry(office, laptop);
  expect(laptop.project(there).name).toBe("Atlas maps");
  await laptop.shared.rename({ id: there, name: "Maps" });
  carry(office, laptop);
  expect([office.project(here).name, laptop.project(there).name]).toEqual(["Maps", "Maps"]);
});

test("a project that comes to a computer later has the name and the start the person chose", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  await office.shared.rename({ id: here, name: "Maps" });
  await office.shared.setWorktreeSettings({ project: here, worktreeByDefault: true });
  carry(office, laptop);
  const there = await laptop.add("atlas", "git@github.com:acme/atlas.git");
  expect(laptop.project(there).name).toBe("Maps");
  expect(laptop.startsInWorktree(there)).toBe(true);
});

test("permissions, trust, variables and what worktrees copy stay with their computer", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  const before = laptop.project(there);
  const { shared } = office;
  await shared.rename({ id: here, name: "Maps" });
  await shared.setWorktreeSettings({
    project: here,
    copyIgnored: [".env.office"],
    defaultBase: null,
    worktreeByDefault: true,
  });
  await shared.setChoices({ project: here, startMode: "full-access" });
  carry(office, laptop);
  expect(office.project(here).choices).toEqual({ startMode: "full-access" });
  expect(office.kept().map(({ name, value }) => [name, value])).toEqual([
    [serverSettingName("projectNames", atlas), "Maps"],
    [serverSettingName("projectWorktrees", atlas), true],
  ]);
  expect(laptop.project(there)).toEqual({ ...before, name: "Maps" });

  const by = "0123456789ab";
  for (const [list, value] of [
    ["projectNames", { trust: "trusted" }],
    ["projectWorktrees", "trusted"],
    ["projectTrust", "trusted"],
    ["projectPermissions", "full"],
    ["projectModes", "full-access"],
    ["projectAgents", { startMode: "full-access" }],
    [
      "projectAgents",
      {
        agent: "claudecode",
        model: null,
        thinkingLevel: null,
        fast: false,
        startMode: "full-access",
      },
    ],
    ["projectIcons", "../../secret.png"],
    ["projectIcons", { kind: "symbol", name: "not-an-icon", color: 0 }],
    ["projectIcons", { kind: "emoji", value: "oops" }],
    ["projectGitText", { style: "own", rules: "" }],
    ["projectGitText", { style: "custom", rules: "a\u0000" }],
    ["projectTitleText", "a\u0000"],
    ["projectTitleText", "🌊".repeat(501)],
  ] as const)
    laptop.put([
      {
        name: serverSettingName(list, atlas),
        value,
        stamp: nextStamp(undefined, now + minute, by),
      },
    ]);
  expect(laptop.project(there)).toEqual({ ...before, name: "Maps" });
});

const opus = { agent: "claudecode", model: "opus", thinkingLevel: null, fast: false };

test("the agent, the model and the icon count on every computer, and so does taking them back", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  await laptop.shared.setChoices({ project: there, startMode: "ask" });
  await office.shared.setChoices({ project: here, startAgent: opus, icon: "public/logo.png" });
  carry(office, laptop);
  expect(laptop.project(there).choices).toEqual({
    startAgent: opus,
    startMode: "ask",
    icon: "public/logo.png",
  });
  await laptop.shared.setChoices({ project: there, startAgent: null, icon: letterIcon });
  carry(office, laptop);
  expect(office.project(here).choices).toEqual({ icon: letterIcon });

  await office.restart();
  expect(office.project(here).choices).toEqual({ icon: letterIcon });
  const settled = office.kept();
  carry(office, laptop);
  expect(office.kept()).toEqual(settled);
  expect(laptop.kept()).toEqual(settled);
});

test("automatic updates stay on the computer that chose them when other choices travel", async () => {
  const office = computer();
  const laptop = computer();
  const here = await office.add("atlas", "https://example.org/team/atlas");
  const there = await laptop.add("atlas", "https://example.org/team/atlas");
  await office.shared.setChoices({
    project: here,
    gitAutoPull: true,
    titleInstructions: "Be brief.",
  });
  carry(office, laptop);
  expect(laptop.entity(there)).toMatchObject({ titleInstructions: "Be brief." });
  expect(laptop.entity(there)).not.toHaveProperty("gitAutoPull");
  await laptop.shared.setChoices({ project: there, gitAutoPull: false, titleInstructions: "" });
  carry(office, laptop);
  expect(office.entity(here)).toMatchObject({ gitAutoPull: true });
  expect(office.entity(here)).not.toHaveProperty("titleInstructions");
  expect(laptop.entity(there)).toMatchObject({ gitAutoPull: false });
});

test("a folder's title instructions travel separately from Git rules, including a clear", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  const other = await laptop.add("other", "https://github.com/acme/other");
  const titleInstructions = "Auf Deutsch.\n\tMit Punkt.";
  await office.shared.setChoices({ project: here, titleInstructions });
  carry(office, laptop);
  expect(laptop.entity(there)).toMatchObject({ titleInstructions });
  expect(laptop.entity(other)).not.toHaveProperty("titleInstructions");
  const gitText = { style: "custom", rules: "In English." } as const;
  await laptop.shared.setChoices({ project: there, gitText });
  await laptop.restart();
  expect(laptop.project(there).choices).toEqual({ titleInstructions, gitText });
  await laptop.shared.setChoices({ project: there, titleInstructions: " \t\n" });
  carry(office, laptop);
  await office.restart();
  expect(office.project(here).choices).toEqual({ gitText });
  expect(office.entity(here)).not.toHaveProperty("titleInstructions");
});

test("a mark follows a folder across computers, restarts and older icon writes", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas");
  const other = await office.add("apple");
  const symbol = { kind: "symbol", name: "map-pin", color: 3 } as const;
  const initials = { kind: "initials", value: "AP", color: 17 } as const;
  await office.shared.setChoices({ project: here, icon: "", folderMark: symbol });
  await office.shared.setChoices({ project: other, icon: "", folderMark: initials });
  carry(office, laptop);
  const there = await laptop.add("atlas");
  expect(laptop.entity(there)).toMatchObject({ icon: "", folderMark: symbol });
  await laptop.restart();
  const emoji = { kind: "emoji", value: "🗺️" } as const;
  await laptop.shared.setChoices({ project: there, icon: "", folderMark: emoji });
  carry(laptop, office);
  expect(office.entity(here)).toMatchObject({ icon: "", folderMark: emoji });
  await office.restart();
  expect(office.project(here).choices).toEqual({ icon: "", folderMark: emoji });
  await office.shared.setChoices({ project: here, icon: "" });
  carry(office, laptop);
  expect(laptop.project(there).choices).toEqual({ icon: "" });
  await laptop.shared.setChoices({ project: there, icon: "", folderMark: symbol });
  carry(laptop, office);
  await office.shared.setChoices({ project: here, icon: null, folderMark: null });
  carry(office, laptop);
  expect(laptop.project(there).choices).toEqual({});
  expect(office.entity(other)).toMatchObject({ icon: "", folderMark: initials });
});

test("how a project's commits are written counts on every computer, and its rules stay with every style", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  const other = await office.add("other", "https://github.com/acme/other");
  const rules = "Start every title with TEA:\nIn English.";
  await office.shared.setChoices({ project: here, gitText: { style: "custom", rules } });
  carry(office, laptop);
  expect(laptop.entity(there)).toMatchObject({ gitText: { style: "custom", rules } });
  expect(office.project(other).choices?.gitText).toBeUndefined();
  await laptop.shared.setChoices({ project: there, gitText: { style: "inherit", rules } });
  carry(office, laptop);
  await office.shared.setChoices({ project: here, icon: "a.png" });
  await office.restart();
  expect(office.project(here).choices).toEqual({
    icon: "a.png",
    gitText: { style: "inherit", rules },
  });
  await office.shared.setChoices({ project: here, gitText: { style: "inherit", rules: "" } });
  carry(office, laptop);
  for (const [place, id] of [
    [office, here],
    [laptop, there],
  ] as const)
    expect(place.project(id).choices?.gitText).toBeUndefined();
  const later = computer();
  const joined = await later.add("atlas", "https://github.com/acme/atlas");
  await later.shared.setChoices({ project: joined, gitText: { style: "conventional", rules: "" } });
  carry(office, later);
  expect(office.project(here).choices?.gitText).toEqual({ style: "conventional", rules: "" });
});

test("a computer that gets the project later has its agent, model and icon", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  await office.shared.setChoices({
    project: here,
    startAgent: opus,
    startMode: "ask",
    icon: "a.png",
  });
  carry(office, laptop);
  const there = await laptop.add("atlas", "https://github.com/acme/atlas");
  expect(laptop.project(there).choices).toEqual({ startAgent: opus, icon: "a.png" });
  expect(laptop.entity(there)).toMatchObject({ startAgent: opus, icon: "a.png" });
});

test("where computers meet with different names, the one the person chose wins over a folder's", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  office.usedAt(here, start + minute);
  const there = await laptop.add("atlas-app", "https://github.com/acme/atlas");
  laptop.renameAlone(there, "Maps");
  await laptop.restart();
  carry(office, laptop);
  expect([office.project(here).name, laptop.project(there).name]).toEqual(["Maps", "Maps"]);
});

test("of two chosen names nobody knows the time of, the computer used last wins, in any order", async () => {
  for (const isTurned of [false, true]) {
    const [office, laptop] = [computer(), computer()];
    const here = await office.add("atlas", "https://github.com/acme/atlas");
    const there = await laptop.add("atlas", "https://github.com/acme/atlas");
    office.usedAt(here, start - 2 * minute);
    laptop.usedAt(there, start - minute);
    office.renameAlone(here, "Old maps");
    laptop.renameAlone(there, "New maps");
    await Promise.all([office.restart(), laptop.restart()]);
    const order = isTurned ? [laptop, office] : [office, laptop];
    for (let times = 0; times < 3; times++) carry(...order);
    expect([office.project(here).name, laptop.project(there).name]).toEqual([
      "New maps",
      "New maps",
    ]);
    const settled = office.kept();
    carry(...order);
    expect(office.kept()).toEqual(settled);
    expect(laptop.kept()).toEqual(settled);

    await office.shared.rename({ id: here, name: "Maps" });
    carry(...order);
    expect(laptop.project(there).name).toBe("Maps");
  }
});

test("a second clone of a repository on one computer keeps its own name", async () => {
  const office = computer();
  const first = await office.add("atlas", "https://github.com/acme/atlas");
  const second = await office.add("atlas-review", "git@github.com:acme/atlas.git");
  await office.shared.rename({ id: first, name: "Maps" });
  expect(office.project(second).name).toBe("atlas-review");
  expect(office.entity(second)).not.toHaveProperty("sharedKey");
  await office.shared.rename({ id: second, name: "Review" });
  expect(office.value("projectNames", atlas)).toBe("Maps");

  office.forget(first);
  await office.shared.ready();
  expect(office.entity(second)).toMatchObject({ sharedKey: atlas, name: "Maps" });
});

test("without an address the folder's name joins projects, unless one computer has two such", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("notes");
  const there = await laptop.add("deep/notes");
  expect(laptop.entity(there)).toMatchObject({ sharedKey: folderKey("notes") });
  await office.shared.rename({ id: here, name: "Diary" });
  carry(office, laptop);
  expect(laptop.project(there).name).toBe("Diary");

  const other = await laptop.add("other/notes");
  for (const id of [there, other]) expect(laptop.entity(id)).not.toHaveProperty("sharedKey");
  expect(laptop.project(other).name).toBe("notes");

  const cloned = await office.add("clone/notes", "https://git.example.com/ada/notes");
  expect(office.entity(cloned)).toMatchObject({ sharedKey: "git.example.com/ada/notes" });
  expect(office.entity(here)).toMatchObject({ sharedKey: folderKey("notes") });
});

test("projects said to be different stay apart everywhere, until that is taken back", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("notes");
  const there = await laptop.add("notes");
  await office.shared.setApart({ project: here, apart: true });
  carry(office, laptop);
  expect(laptop.entity(there)).toMatchObject({ sharedKey: folderKey("notes"), apart: true });
  await office.shared.rename({ id: here, name: "Diary" });
  carry(office, laptop);
  expect(laptop.project(there).name).toBe("notes");

  await laptop.shared.setApart({ project: there, apart: false });
  carry(office, laptop);
  expect(office.entity(here)).not.toHaveProperty("apart");
  carry(office, laptop);
  expect(laptop.project(there).name).toBe("Diary");

  const cloned = await office.add("atlas", "https://github.com/acme/atlas");
  await expect(office.shared.setApart({ project: cloned, apart: true })).rejects.toMatchObject({
    code: "not_allowed",
  });
});

test("a remote added later is seen when an app connects, but not read at every connection", async () => {
  const office = computer();
  const id = await office.add("atlas");
  await office.shared.starting();
  office.setOrigin("atlas", "git@github.com:acme/atlas.git");
  office.shared.appConnected();
  await office.shared.ready();
  expect(office.entity(id)).toMatchObject({ sharedKey: folderKey("atlas") });
  now += minute;
  office.shared.appConnected();
  await office.shared.ready();
  expect(office.entity(id)).toMatchObject({ sharedKey: atlas });
});

test("a removed setting is offered again by a computer that still has the project", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("atlas", "https://github.com/acme/atlas");
  await office.shared.rename({ id: here, name: "Maps" });
  const [setting] = office.kept();
  office.put([{ ...setting!, value: null, stamp: nextStamp(setting!.stamp, now, "0123456789ab") }]);
  expect(office.project(here).name).toBe("Maps");
  await office.restart();
  carry(office, laptop);
  expect(laptop.value("projectNames", atlas)).toBe("Maps");
});

test("a removal is forgotten after half a year, and an app that still has it cannot bring it back", async () => {
  const office = computer();
  const name = serverSettingName("projectNames", atlas);
  const stamp = { at: now - 200 * 24 * 60 * minute, count: 0, by: "0123456789ab" };
  office.put([{ name, value: null, stamp }]);
  expect(office.kept()).toEqual([]);
  office.put([{ name: serverSettingName("favorites", "fake/one"), value: null, stamp }]);
  expect(office.kept()).toHaveLength(1);
});

test("a moved folder keeps its choices when another computer already shares the new name", async () => {
  const [office, laptop] = [computer(), computer()];
  const here = await office.add("old");
  await office.shared.rename({ id: here, name: "Notes" });
  await office.shared.setChoices({
    project: here,
    icon: letterIcon,
    startAgent: { ...opus, model: "sonnet" },
  });
  const there = await laptop.add("new");
  await laptop.shared.rename({ id: there, name: "Other" });
  await laptop.shared.setChoices({ project: there, startAgent: opus, icon: "public/logo.png" });
  await laptop.shared.setWorktreeSettings({ project: there, worktreeByDefault: true });
  carry(laptop, office);
  const { name, choices } = office.project(here);
  const check = () => {
    expect(office.project(here)).toMatchObject({ name });
    expect(office.project(here).choices).toEqual(choices);
    expect(office.startsInWorktree(here)).toBe(false);
  };
  await office.relocate(here, "new");
  check();
  await office.restart();
  check();
});

test("only personal choices travel and reset follows each clone’s file", async () => {
  const office = computer();
  const laptop = computer();
  const url = "https://github.com/acme/atlas";
  const project = await office.add("one", url, {
    worktreeByDefault: true,
    icon: "",
    commands: [{ name: "Test", line: "test" }],
  });
  expect(office.startsInWorktree(project)).toBe(true);
  expect(office.kept()).toEqual([]);
  const other = await laptop.add("two", url, { worktreeByDefault: false });
  carry(office, laptop);
  expect(laptop.startsInWorktree(other)).toBe(false);
  expect(laptop.project(other).choices?.icon).toBeUndefined();
  await laptop.shared.setWorktreeSettings({ project: other, worktreeByDefault: false });
  carry(laptop, office);
  expect(office.startsInWorktree(project)).toBe(false);
  await office.restart();
  expect(office.startsInWorktree(project)).toBe(false);
  await laptop.shared.setWorktreeSettings({ project: other, worktreeByDefault: null });
  carry(laptop, office);
  expect(office.startsInWorktree(project)).toBe(true);
  expect(laptop.startsInWorktree(other)).toBe(false);
});
