import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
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
