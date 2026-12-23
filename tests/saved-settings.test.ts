import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import type { DesktopServer, ServerState } from "../apps/web/src/desktop";
import { createKept } from "../apps/web/src/saved-settings/kept";
import { createSync } from "../apps/web/src/saved-settings/sync";
import type { MachineSettings, SettingsChange } from "../apps/web/src/sessions/data";
import { connectDesktop, fastBackoff, until, type Desktop } from "./desktop-support";

const hour = 60 * 60 * 1000;

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  };
}

let folder: { path: string; remove: () => Promise<void> };
const desktops = new Set<Desktop>();
const apps = new Set<ReturnType<typeof createSync>>();

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  for (const app of apps) app.reset();
  for (const desktop of desktops) desktop.close();
  apps.clear();
  desktops.clear();
  killStartedServers();
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

const dataDir = (name: string) => join(folder.path, name);
const startNamed = (name: string) => startListening(dataDir(name));
async function stop(server: ServerProcess) {
  server.child.kill("SIGTERM");
  await server.exited;
}

/** An app of the person, with a clock that is off by some time. */
function app(clockOff = 0) {
  const storage = memoryStorage();
  const kept = createKept(
    () => storage,
    () => Date.now() + clockOff,
  );
  const sync = createSync(kept, () => storage);
  apps.add(sync);
  return {
    kept,
    sync,
    value: (name: string) => kept.get(name)?.value,
    connect(computer: string, change: (server: DesktopServer) => DesktopServer = (own) => own) {
      const desktop = connectDesktop(join(dataDir(computer), "server.sock"), fastBackoff);
      desktops.add(desktop);
      const leave = sync.follow(computer, change(desktop.server));
      return () => {
        leave();
        desktop.close();
        desktops.delete(desktop);
      };
    },
    inStep: (computer: string) =>
      until(() => sync.inStep(computer).state === "in-step", `settings in step with ${computer}`),
  };
}

type App = ReturnType<typeof app>;
const has = (one: App, name: string, value: unknown) =>
  until(
    () => JSON.stringify(one.value(name)) === JSON.stringify(value),
    `${name} as ${JSON.stringify(value)}`,
  );

describe("two servers and two apps", () => {
  test("a change made anywhere is everywhere, through an app that is connected to both", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const desk = app();
    const laptop = app();
    desk.connect("one");
    desk.connect("two");
    laptop.connect("two");
    await Promise.all([desk.inStep("one"), desk.inStep("two"), laptop.inStep("two")]);
    laptop.kept.change("theme", "dark");
    await has(desk, "theme", "dark");
    const third = app();
    third.connect("one");
    await has(third, "theme", "dark");
    desk.kept.change("sidebar.sort", "name");
    await Promise.all([has(laptop, "sidebar.sort", "name"), has(third, "sidebar.sort", "name")]);
  }, 60_000);

  test("a server that was off and an app that was offline catch up, and the last change wins", async () => {
    const two = await startNamed("two");
    await startNamed("one");
    const desk = app();
    const laptop = app(1000);
    desk.connect("one");
    desk.connect("two");
    const leave = laptop.connect("two");
    await Promise.all([desk.inStep("one"), desk.inStep("two"), laptop.inStep("two")]);
    leave();
    await stop(two);
    desk.kept.change("theme", "light");
    laptop.kept.change("font", "inter");
    laptop.kept.change("theme", "dark");
    desk.kept.change("codeFont", "geist-mono");
    await desk.inStep("one");
    await startNamed("two");
    laptop.connect("two");
    for (const one of [desk, laptop]) {
      await has(one, "theme", "dark");
      await has(one, "font", "inter");
      await has(one, "codeFont", "geist-mono");
    }
  }, 60_000);

  test("a new, empty server has the settings within a second of the first connection", async () => {
    await startNamed("one");
    const desk = app();
    desk.kept.change("theme", "dark");
    desk.kept.write("font", "inter");
    desk.kept.write("sidebar.sort", "active");
    const at = new Map<string, number>();
    desk.sync.subscribe(() => {
      const { state } = desk.sync.inStep("one");
      if (!at.has(state)) at.set(state, Date.now());
    });
    desk.connect("one");
    await desk.inStep("one");
    expect(at.get("in-step")! - at.get("exchanging")!).toBeLessThan(1000);
    const phone = app();
    phone.connect("one");
    await has(phone, "theme", "dark");
    expect(phone.value("font")).toBe("inter");
    expect(phone.value("sidebar.sort")).toBeUndefined();
  }, 60_000);

  test("clocks that are hours off in both directions do not hide a later change", async () => {
    await startNamed("one");
    const [ahead, behind] = [app(11 * hour), app(-11 * hour)];
    ahead.connect("one");
    behind.connect("one");
    await Promise.all([ahead.inStep("one"), behind.inStep("one")]);
    ahead.kept.change("theme", "dark");
    await has(behind, "theme", "dark");
    behind.kept.change("theme", "light");
    await has(ahead, "theme", "light");
  }, 60_000);

  test.each([
    ["ahead", 3650 * 24 * hour],
    ["behind", -3650 * 24 * hour],
  ])(
    "a clock that is years %s wins nowhere and is named, until it is right",
    async (_, clockOff) => {
      await startNamed("one");
      const desk = app();
      desk.kept.change("theme", "light");
      desk.connect("one");
      await desk.inStep("one");
      const wrong = app(clockOff);
      wrong.kept.change("theme", "dark");
      const leave = wrong.connect("one");
      await until(() => wrong.sync.inStep("one").state === "clock", "the wrong clock");
      leave();
      const fresh = app();
      fresh.connect("one");
      await has(fresh, "theme", "light");
      expect(desk.value("theme")).toBe("light");
    },
    60_000,
  );
});

/** A computer's own server, as an app connected to it alone uses it. */
async function computer(name: string) {
  const desktop = connectDesktop(join(dataDir(name), "server.sock"), fastBackoff);
  desktops.add(desktop);
  const { source, server } = desktop;
  await until(() => !!source.getState()?.settings, `the settings of ${name}`);
  const settings = () => source.getState()!.settings!;
  return {
    settings,
    change: async (change: SettingsChange) =>
      expect(await source.updateSettings(change)).toMatchObject({ ok: true }),
    follow: async (names: string[]) =>
      expect(await source.followSharedSettings(names)).toMatchObject({ ok: true }),
    hasWords: (words: string[]) =>
      vi.waitFor(
        async () => {
          const outcome = await server.request("dictation.wordList", { project: null });
          if (outcome.outcome !== "result") throw new Error("No word list");
          expect(outcome.result.terms.map(({ term }) => term)).toEqual(words);
        },
        { timeout: 15_000 },
      ),
    async addWord(term: string) {
      const outcome = await server.request("dictation.addTerm", {
        project: null,
        term,
        heardAs: [],
      });
      if (outcome.outcome !== "result") throw new Error("Not added");
      return outcome.result.id;
    },
    removeWord: (id: string) => server.request("dictation.removeTerm", { id }),
    has: (change: Partial<MachineSettings>) =>
      until(
        () =>
          Object.entries(change).every(
            ([key, value]) =>
              JSON.stringify(settings()[key as keyof MachineSettings]) === JSON.stringify(value),
          ),
        `${JSON.stringify(change)} on ${name}`,
      ),
  };
}

describe("settings that a server itself uses", () => {
  test("a change made on one computer is on every other, also on one that was off", async () => {
    const two = await startNamed("two");
    await startNamed("one");
    const desk = app();
    desk.connect("one");
    desk.connect("two");
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await Promise.all([desk.inStep("one"), desk.inStep("two")]);
    await forge.change({ branchPrefix: "feat/", scope: "everywhere" });
    await kiln.has({ branchPrefix: "feat/", onlyHere: [] });
    const id = await forge.addWord("Whaleshark");
    await kiln.hasWords(["Whaleshark"]);
    await kiln.addWord("Forge");
    await stop(two);
    await forge.removeWord(id);
    await forge.change({ worktreeIdleDays: 30, defaultPermissionMode: "ask" });
    await desk.inStep("one");
    await startNamed("two");
    const again = await computer("two");
    await again.has({ worktreeIdleDays: 30, defaultPermissionMode: "full-access" });
    for (const one of [forge, again]) await one.hasWords(["Forge"]);
  }, 60_000);

  test("computers that never met agree on the one met first, or on the last change", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await kiln.change({ branchPrefix: "kiln/", onlyModels: { b: ["y"] }, agentPreferences: {} });
    await forge.change({ branchPrefix: "forge/", onlyModels: { a: ["x"] }, agentPreferences: {} });
    await kiln.change({ snoozeUntilLimit: true });
    const desk = app();
    desk.connect("one");
    await desk.inStep("one");
    desk.connect("two");
    for (const one of [forge, kiln])
      await one.has({
        branchPrefix: "forge/",
        snoozeUntilLimit: true,
        onlyModels: one === forge ? { a: ["x"], b: ["y"] } : { b: ["y"], a: ["x"] },
      });
    expect(desk.sync.meetings.met()).toEqual([
      {
        computer: "two",
        had: [{ setting: "branchPrefix", parts: new Map([["", "kiln/"]]) }],
      },
    ]);
  }, 60_000);

  test("a value for one computer only stays there, until it goes back to the shared one", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const desk = app();
    desk.connect("one");
    desk.connect("two");
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await Promise.all([desk.inStep("one"), desk.inStep("two")]);
    await kiln.change({ branchPrefix: "kiln/", scope: "here" });
    await forge.change({ branchPrefix: "feat/", scope: "everywhere" });
    await forge.change({ worktreeIdleDays: 7, scope: "everywhere" });
    await kiln.has({ worktreeIdleDays: 7, branchPrefix: "kiln/", onlyHere: ["branchPrefix"] });
    expect(forge.settings().branchPrefix).toBe("feat/");
    await kiln.follow(["branchPrefix"]);
    await kiln.has({ branchPrefix: "feat/", onlyHere: [] });
  }, 60_000);

  test("no server writes a value into its log", async () => {
    const [one, two] = await Promise.all([startNamed("one"), startNamed("two")]);
    const desk = app();
    desk.connect("one");
    desk.connect("two");
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await Promise.all([desk.inStep("one"), desk.inStep("two")]);
    await forge.change({ branchInstructions: "made-up instruction", scope: "everywhere" });
    await forge.addWord("Madeupword");
    await kiln.has({ branchInstructions: "made-up instruction" });
    await kiln.hasWords(["Madeupword"]);
    for (const server of [one, two])
      expect(server.stderr()).not.toMatch(/made-up instruction|Madeupword/);
  }, 60_000);
});

describe("a side that does not know the feature", () => {
  const without = (server: DesktopServer): DesktopServer => {
    const strip = (state: ServerState): ServerState =>
      state.state === "connected"
        ? { ...state, features: state.features.filter((name) => name !== "saved-settings") }
        : state;
    return {
      ...server,
      getState: async () => strip(await server.getState()),
      onStateChange: (listener) => server.onStateChange((state) => listener(strip(state))),
      request: (method, ...rest) => {
        if (method.startsWith("savedSettings."))
          throw new Error("An older server has no such call");
        return server.request(method, ...rest);
      },
    };
  };

  test("is asked nothing and is named", async () => {
    await startNamed("one");
    const desk = app();
    desk.kept.change("theme", "dark");
    desk.connect("one", without);
    await until(() => desk.sync.inStep("one").state === "old-server", "the older server");
    desk.kept.change("theme", "light");
    expect(desk.sync.inStep("one")).toEqual({ state: "old-server" });
  }, 60_000);

  test("an older app between two newer ones loses nothing of a later version", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const later = app();
    later.kept.change("later.version", { depth: [1, null] });
    const leave = later.connect("one");
    await later.inStep("one");
    leave();
    const today = app();
    today.connect("one");
    today.connect("two");
    await Promise.all([has(today, "later.version", { depth: [1, null] }), today.inStep("two")]);
    await today.inStep("one");
    const other = app();
    other.connect("two");
    await has(other, "later.version", { depth: [1, null] });
  }, 60_000);
});
