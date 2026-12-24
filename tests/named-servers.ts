import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, vi } from "vite-plus/test";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import type { MachineSettings, SettingsChange } from "../apps/web/src/sessions/data";
import { connectDesktop, fastBackoff, until, type Desktop } from "./desktop-support";
import { desktopApp } from "./saved-settings-app";

let folder: { path: string; remove: () => Promise<void> };
const desktops = new Set<Desktop>();
const apps = new Set<App>();

/** Before each test an empty folder for its servers, and after it the end of all that it started. */
export function useNamedServers(): void {
  beforeEach(async () => {
    folder = await temporaryFolder();
  });
  afterEach(async () => {
    for (const app of apps) app.close();
    for (const desktop of desktops) desktop.close();
    apps.clear();
    desktops.clear();
    killStartedServers();
    await folder.remove();
  });
  afterAll(removeIsolatedEnvironment);
}

const dataDir = (name: string) => join(folder.path, name);
export const startNamed = (name: string) => startListening(dataDir(name));
export async function stop(server: ServerProcess) {
  server.child.kill("SIGTERM");
  await server.exited;
}

const socketOf = (computer: string) => join(dataDir(computer), "server.sock");
export function app(clockOff = 0) {
  const made = desktopApp(socketOf, clockOff);
  apps.add(made);
  return made;
}

type App = ReturnType<typeof desktopApp>;
export const has = (one: App, name: string, value: unknown) =>
  until(
    () => JSON.stringify(one.value(name)) === JSON.stringify(value),
    `${name} as ${JSON.stringify(value)}`,
  );

/** A computer's own server, as an app connected to it alone uses it. */
export async function computer(name: string) {
  const desktop = connectDesktop(socketOf(name), fastBackoff);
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
