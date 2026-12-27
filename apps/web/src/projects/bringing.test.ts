import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { appFailures, failed, ok, type Clone, type SessionSource } from "../sessions";
import { type Bringing, bringAgain, bringTo, goOn, resetBringing, stopBringing } from "./bringing";

const key = "github.com/acme/atlas";
const atlas = { name: "Atlas", sharedKey: key, address: "https://github.com/acme/atlas.git" };
const none: ReadonlySet<string> = new Set();
const storageKey = "whaleshark.projects-to-bring";
const stored = () => JSON.parse(localStorage.getItem(storageKey) ?? "[]") as unknown[];

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  });
  resetBringing();
});
afterEach(() => vi.unstubAllGlobals());

function computer(features = ["shared-projects", "github-repositories"]) {
  let connection = 1;
  const source = {
    getConnection: () => ({
      source: "server",
      live: true,
      state: { state: "connected", connection, features },
    }),
    bringProject: vi.fn<SessionSource["bringProject"]>(async () => ok({ clone: "c1" })),
    startClone: vi.fn<SessionSource["startClone"]>(async () => ok("c1")),
    projectRepositories: vi.fn<SessionSource["projectRepositories"]>(async () => ok([])),
  };
  return {
    ...source,
    reconnect: () => connection++,
    /** Goes on, and waits for the answers. */
    async goOn(clones: readonly Clone[] = [], keys = none) {
      goOn(source as unknown as SessionSource, "laptop", clones, keys);
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}

const clone = (state: Clone["state"], own: object = {}) =>
  ({ id: "c1", url: atlas.address, state, ...own }) as Clone;

test("an entry waits for its computer, also through a restart, and is gone once it is there", async () => {
  bringTo(["laptop", "shelf"], atlas);
  expect(stored()).toHaveLength(2);
  const laptop = computer();
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledExactlyOnceWith({ address: atlas.address });
  await laptop.goOn([clone("running")]);
  await laptop.goOn([clone("done")], new Set([key]));
  expect(laptop.bringProject).toHaveBeenCalledOnce();
  expect(stored()).toMatchObject([{ machine: "shelf", key }]);
});

test("a computer that has the project already ends it at once", async () => {
  const laptop = computer();
  laptop.bringProject.mockResolvedValue(ok({ project: "p1" }));
  bringTo(["laptop"], atlas);
  await laptop.goOn();
  expect(stored()).toEqual([]);
});

test("a lost connection asks again on the next one, and a failure waits for the person", async () => {
  const laptop = computer();
  bringTo(["laptop"], atlas);
  laptop.bringProject.mockResolvedValueOnce(failed(appFailures.connection_lost));
  await laptop.goOn();
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledTimes(1);
  laptop.reconnect();
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledTimes(2);

  await laptop.goOn([clone("failed", { code: "not_found", message: "There is no such one." })]);
  expect(stored()).toMatchObject([
    { failure: { code: "not_found", message: "There is no such one." } },
  ]);
  laptop.reconnect();
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledTimes(2);

  const [entry] = stored() as [Parameters<typeof bringAgain>[0]];
  bringAgain(entry);
  expect(stored()[0]).not.toHaveProperty("failure");
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledTimes(3);
});

test("a clone that failed on another computer while away waits for a retry", async () => {
  bringTo(["laptop"], atlas);
  await computer().goOn();
  const saved = localStorage.getItem(storageKey)!;
  resetBringing();
  localStorage.setItem(storageKey, saved);

  const laptop = computer();
  const failure = { code: "not_found", message: "There is no such one." };
  await laptop.goOn([clone("failed", failure)]);
  expect(laptop.bringProject).not.toHaveBeenCalled();
  expect(stored()).toMatchObject([{ failure }]);
  bringAgain(stored()[0] as Bringing);
  await laptop.goOn([clone("failed", failure)]);
  expect(laptop.bringProject).toHaveBeenCalledOnce();
});

test("with too many clones there it waits for one to end", async () => {
  const laptop = computer();
  const others = [clone("running", { id: "a" }), clone("running", { id: "b" })];
  bringTo(["laptop"], atlas);
  laptop.bringProject.mockResolvedValueOnce(failed("Two clones run.", "too_many_clones"));
  await laptop.goOn(others);
  await laptop.goOn(others);
  expect(laptop.bringProject).toHaveBeenCalledTimes(1);
  await laptop.goOn(others.slice(1));
  expect(laptop.bringProject).toHaveBeenCalledTimes(2);
  expect(stored()[0]).not.toHaveProperty("failure");
});

test("one that was cancelled or called off is not brought", async () => {
  const laptop = computer();
  bringTo(["laptop"], atlas);
  await laptop.goOn();
  const [entry] = stored() as [Bringing];
  await laptop.goOn([clone("cancelled")]);
  expect(stored()).toEqual([]);

  bringTo(["laptop"], atlas);
  stopBringing(entry);
  await laptop.goOn();
  expect(laptop.bringProject).toHaveBeenCalledOnce();
});

test("an earlier server clones, unless it has the repository of GitHub already", async () => {
  const laptop = computer(["github-repositories"]);
  laptop.projectRepositories.mockResolvedValueOnce(
    ok([{ project: "p1", owner: "Acme", name: "atlas" }]),
  );
  bringTo(["laptop"], atlas);
  await laptop.goOn();
  expect(stored()).toEqual([]);
  bringTo(["laptop"], atlas);
  await laptop.goOn();
  expect(laptop.startClone).toHaveBeenCalledExactlyOnceWith({ url: atlas.address });
  expect(laptop.bringProject).not.toHaveBeenCalled();

  bringTo(["laptop"], { name: "Notes", sharedKey: "folder:notes" });
  await laptop.goOn([clone("running")]);
  expect(stored()).toContainEqual(
    expect.objectContaining({
      key: "folder:notes",
      failure: { message: "The server there needs an update before it can add Notes." },
    }),
  );
});

test("what storage holds is read with care, and a project nothing can bring is not kept", () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify([
      null,
      { machine: "laptop", key, name: "Atlas", what: { address: "ext::sh -c x" } },
      { machine: "laptop", key, name: "Atlas", what: { folder: "../x" } },
    ]),
  );
  bringTo(["shelf"], atlas);
  expect(stored()).toHaveLength(1);
  bringTo(["laptop"], { name: "Alone" });
  expect(stored()).toHaveLength(1);
});

test("only a missing folder without an address gets instructions to bring it over", async () => {
  const laptop = computer();
  laptop.bringProject.mockResolvedValueOnce(
    failed("There is no folder notes in the usual places on this computer.", "not_found"),
  );
  bringTo(["laptop"], { name: "Notes", sharedKey: "folder:notes" });
  await laptop.goOn();
  expect(stored()).toMatchObject([
    {
      failure: {
        message: expect.stringMatching(
          /no address to copy it from.*push.*Git host.*bring.*folder/i,
        ),
      },
    },
  ]);
  laptop.bringProject.mockResolvedValueOnce(failed("The repository is private.", "not_found"));
  bringTo(["laptop"], atlas);
  await laptop.goOn();
  expect(stored()).toContainEqual(
    expect.objectContaining({
      key,
      failure: expect.objectContaining({ message: "The repository is private." }),
    }),
  );
});
