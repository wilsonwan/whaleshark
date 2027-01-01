import {
  defaultBranchPrefix,
  favoritesEntityId,
  firstMetStamp,
  savedSettings,
  settingsEntityId,
  type PriceRow,
  type SavedSetting,
  type SettingsValues,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { WordLists } from "./dictation/word-lists.ts";
import { Favorites } from "./favorites.ts";
import type { Call } from "./methods.ts";
import { migrations } from "./migrations.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { Settings, type SettingsAgent } from "./settings.ts";
import { memoryDatabase } from "./test-connection.ts";
import { DatabaseSync } from "node:sqlite";

const start = 1_790_000_000_000;
let at = start;

function computer(db = memoryDatabase()) {
  const now = () => at++;
  const directory = new Directory();
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const containsToken = (text: string) => text.includes("private-token");
  const saved = new SavedSettings(db, now);
  const settings = new Settings({ saved, db, directory, containsToken, log });
  settings.load();
  const favorites = new Favorites({ saved, now, db, directory, containsToken, log });
  favorites.load();
  const words = new WordLists({ db, log }, saved, { now } as ConstructorParameters<
    typeof WordLists
  >[2]);
  const sent: SavedSetting[] = [];
  const call = {
    transfers: {},
    subscribe: () => {},
    sendEvent: (_name: string, data: { settings: SavedSetting[] }) => sent.push(...data.settings),
  } as unknown as Call;
  const kept = () =>
    (
      saved.handlers["savedSettings.subscribe"]({}, call) as {
        settings: SavedSetting[];
      }
    ).settings;
  kept();
  return {
    db,
    directory,
    logs,
    settings,
    favorites,
    words,
    sent,
    kept,
    values: () => settings.values,
    onlyHere: () => directory.get("settings", settingsEntityId)?.data.onlyHere,
    models: () =>
      directory.get("favorites", favoritesEntityId)?.data.models.map(({ model }) => model),
    put: (list: SavedSetting[]) =>
      void saved.handlers["savedSettings.put"]({ settings: list }, { transfers: {} } as Call),
  };
}
type Computer = ReturnType<typeof computer>;

/** What an app connected to both does. */
function carry(...computers: Computer[]) {
  for (const from of computers) for (const to of computers) if (from !== to) to.put(from.kept());
}

const price = (model: string, input = 1): PriceRow => ({
  agent: "fake",
  model,
  input,
  output: 2,
  cacheRead: 0,
  cacheWrite: 0,
});

test("a change on one computer is announced once and used on the other", () => {
  const [one, two] = [computer(), computer()];
  one.settings.update("person", { branchPrefix: "feat/", worktreeIdleDays: 30, keepAwake: false });
  expect(one.sent.map(({ name, value }) => [name, value])).toEqual([
    ["server.branchPrefix", "feat/"],
    ["server.worktreeIdleDays", 30],
  ]);
  carry(one, two);
  expect(two.values()).toMatchObject({ branchPrefix: "feat/", worktreeIdleDays: 30 });
  expect(two.values().keepAwake).toBe(true);
  expect(two.logs.join()).not.toContain("feat/");
  expect(computer(two.db).values().branchPrefix).toBe("feat/");
});

test("prices, shown models, favorites and words merge, and a removed one stays away", () => {
  const [one, two] = [computer(), computer()];
  one.settings.update("person", {
    priceOverrides: [price("a"), price("b")],
    onlyModels: { fake: ["a"] },
    agentPreferences: { fake: { hidden: ["x"], off: true } },
  });
  two.settings.update("person", {
    priceOverrides: [price("c")],
    onlyModels: { other: ["b"] },
    agentPreferences: {
      fake: { env: [{ name: "REGION", value: "here" }] },
      other: { added: [{ id: "m/1" }] },
    },
  });
  one.favorites.add({ agent: "fake", model: "a", name: "A" });
  two.favorites.add({ agent: "fake", model: "b", name: "B" });
  const gone = one.words.write({ project: null, term: "Whaleshark", heardAs: ["whale shark"] });
  two.words.write({ project: null, term: "Forge", heardAs: [] });
  carry(one, two);
  for (const { values, models, words } of [one, two]) {
    expect(
      values()
        .priceOverrides?.map(({ model }) => model)
        .sort(),
    ).toEqual(["a", "b", "c"]);
    expect(values().onlyModels).toEqual({ fake: ["a"], other: ["b"] });
    expect(models()).toEqual(["a", "b"]);
    expect(words.merged().map(({ term }) => term)).toEqual(["Forge", "Whaleshark"]);
  }
  expect(one.values().agentPreferences).toEqual({
    fake: { hidden: ["x"], off: true },
    other: { added: [{ id: "m/1" }] },
  });
  expect(two.values().agentPreferences?.fake).toEqual({
    hidden: ["x"],
    env: [{ name: "REGION", value: "here" }],
  });

  one.words.remove(gone.id);
  one.favorites.remove({ agent: "fake", model: "a" });
  one.settings.update("person", { priceOverrides: [price("c", 5)] });
  carry(two, one);
  for (const { values, models, words } of [one, two]) {
    expect(values().priceOverrides).toEqual([price("c", 5)]);
    expect(models()).toEqual(["b"]);
    expect(words.merged().map(({ term }) => term)).toEqual(["Forge"]);
  }
});

test("the name and colour of an agent follow, and that it was removed stays with its computer", () => {
  const [one, two] = [computer(), computer()];
  const reef = { name: "Reef", colour: "#d14343" };
  two.settings.update("person", {
    agentPreferences: { fake: { off: true } },
    agentDetails: { fake: { removed: true } },
  });
  one.settings.update("person", { agentDetails: { fake: reef, other: { colour: "#3a6fe0" } } });
  carry(one, two);
  expect(two.values().agentDetails).toEqual({
    fake: { ...reef, removed: true },
    other: { colour: "#3a6fe0" },
  });
  expect(computer(two.db).values().agentDetails).toEqual(two.values().agentDetails);
  expect(two.logs.join()).not.toContain("Reef");
  two.settings.update("person", {
    agentDetails: { fake: { removed: true } },
    changed: { agentDetails: ["fake"] },
  });
  carry(two, one);
  expect(one.values().agentDetails).toEqual({ other: { colour: "#3a6fe0" } });
  expect(two.values().agentDetails).toEqual({
    fake: { removed: true },
    other: { colour: "#3a6fe0" },
  });
});

test("deleting the older of two offline renames leaves the other word on both computers", () => {
  const [one, two] = [computer(), computer()];
  const { id } = one.words.write({ project: null, term: "Mercury", heardAs: [] });
  carry(one, two);
  const mars = one.words.write({ id, term: "Mars" });
  const venus = two.words.write({ id, term: "Venus" });
  carry(one, two);
  expect(one.words.merged()).toEqual([venus, mars]);
  one.words.remove(mars.id);
  carry(one, two);
  for (const { words } of [one, two]) expect(words.merged()).toEqual([venus]);
});

test("a term is the same whoever adds it, and a spelling two terms share goes to the newest", () => {
  const [one, two] = [computer(), computer()];
  one.words.write({ project: null, term: "whaleshark", heardAs: ["shark"] });
  two.words.write({ project: null, term: "Whaleshark", heardAs: ["wale"] });
  two.words.write({ project: null, term: "Sharky", heardAs: ["shark"] });
  one.words.write({ project: null, term: "Shoal", heardAs: ["shark one"] });
  carry(one, two);
  expect(one.words.merged()).toEqual(two.words.merged());
  expect(one.words.merged().map(({ term, heardAs }) => [term, heardAs])).toEqual([
    ["Shoal", ["shark one"]],
    ["Sharky", ["shark"]],
    ["Whaleshark", ["wale"]],
  ]);
});

test("a value for one computer stays there until the person goes back", () => {
  const [one, two] = [computer(), computer()];
  two.settings.update("person", { branchPrefix: "two/", scope: "here" });
  expect(two.kept()).toEqual([]);
  expect(two.onlyHere()).toEqual(["branchPrefix"]);
  one.settings.update("person", { branchPrefix: "all/", scope: "everywhere" });
  carry(one, two);
  expect(two.values().branchPrefix).toBe("two/");
  const again = computer(two.db);
  expect(again.values().branchPrefix).toBe("two/");
  expect(again.onlyHere()).toEqual(["branchPrefix"]);
  again.settings.update("person", { branchPrefix: "still/" });
  carry(one, again);
  expect(one.values().branchPrefix).toBe("all/");
  again.settings.follow(["branchPrefix", "keepAwake", "unknown"]);
  expect(again.values().branchPrefix).toBe("all/");
  expect(again.onlyHere()).toEqual([]);
});

test("session title instructions can follow or stay on one computer independently of Git rules", () => {
  const [one, two] = [computer(), computer()];
  two.settings.update("person", { titleInstructions: "Locally.", scope: "here" });
  one.settings.update("person", {
    titleInstructions: "Across computers.",
    gitTextRules: "Mention the ticket.",
    scope: "everywhere",
  });
  carry(one, two);
  const again = computer(two.db);
  expect(again.onlyHere()).toEqual(["titleInstructions"]);
  expect(again.values()).toMatchObject({
    titleInstructions: "Locally.",
    gitTextRules: "Mention the ticket.",
  });
  again.settings.follow(["titleInstructions"]);
  expect(again.values().titleInstructions).toBe("Across computers.");
  again.settings.update("person", { titleInstructions: " \t" });
  carry(one, again);
  expect(one.values().titleInstructions).toBe("");
  expect(one.logs.join("\n")).not.toContain("Across computers.");
});

test("a change for every computer ends the value for this one", () => {
  const one = computer();
  one.settings.update("person", { promptSuggestions: false, scope: "here" });
  one.settings.update("person", { promptSuggestions: false, scope: "everywhere" });
  expect(one.onlyHere()).toEqual([]);
  expect(one.kept()).toMatchObject([{ name: "server.promptSuggestions", value: false }]);
});

test("a change an agent makes is for its own computer only", async () => {
  const one = computer();
  const confirm = vi.fn<SettingsAgent["confirm"]>(async (_details, _stale, apply) =>
    apply((write) => write()),
  );
  const agent: SettingsAgent = {
    session: "a",
    now: () => 0,
    check: () => {},
    scrub: (text) => text,
    commit: (write) => write(),
    confirm,
  };
  await one.settings.update(agent, { branchPrefix: "bot/" });
  expect(confirm).not.toHaveBeenCalled();
  await one.settings.update(agent, { continueAfterLimit: true });
  expect(confirm).toHaveBeenCalledOnce();
  expect(one.values()).toMatchObject({ branchPrefix: "bot/", continueAfterLimit: true });
  expect(one.onlyHere()).toEqual(["branchPrefix", "continueAfterLimit"]);
  expect(one.kept()).toEqual([]);
});

test("what decides what an agent may do is never taken from elsewhere", () => {
  const one = computer();
  const before = { ...one.values() };
  const names = [
    "defaultPermissionMode",
    "defaultProjectTrust",
    "agentSettingsAccess",
    "agentAnswerScope",
    "agentBrowserAccess",
    "allowPortForwardStreams",
    "discoverSessionPorts",
    "titleApi",
    "titleWriter",
    "worktreeFolder",
    "projectsFolder",
    "displayName",
    "keepAwake",
    "keepRecord",
    "subagentsRunning",
  ];
  const values = [
    "full-access",
    "trusted",
    "widened",
    "any",
    false,
    true,
    false,
    null,
    "api",
    "/",
    "~/code",
    "x",
    false,
    false,
    9,
  ];
  one.put(
    names.map((name, index) => ({
      name: `server.${name}`,
      value: values[index],
      stamp: { at: start, count: 0, by: "a" },
    })),
  );
  expect(one.kept()).toHaveLength(names.length);
  expect(one.values()).toEqual(before);
  expect(computer(one.db).values()).toEqual(before);
});

test("a value it cannot use is kept and passed on, and counts as nothing chosen", () => {
  const [one, two] = [computer(), computer()];
  const setting = (name: string, value: unknown, count = 0): SavedSetting => ({
    name: `server.${name}`,
    value,
    stamp: { at, count, by: "a" },
  });
  one.settings.update("person", { branchPrefix: "feat/" });
  const odd = [
    setting("branchPrefix", { later: true }),
    setting("branchInstructions", "private-token"),
    setting("onlyModels/fake", 5),
    setting("onlyModels/other", ["a"]),
    setting("later/x", [1]),
  ];
  one.put(odd);
  expect(one.values()).toMatchObject({
    branchPrefix: defaultBranchPrefix,
    branchInstructions: "",
    gitTextStyle: "repository",
    gitTextRules: "",
    pullRequestTemplate: true,
    dropAgentCredit: false,
    onlyModels: { other: ["a"] },
  });
  carry(one, two);
  expect(two.kept()).toEqual(one.kept());
  expect(one.kept()).toHaveLength(odd.length);
});

test("values from before stamps are shared as the oldest, and none that an app left before the update counts", () => {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  onTestFinished(() => db.close());
  for (const migration of migrations.slice(0, 40)) migration.run(db);
  const store = db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)");
  const stored: Partial<SettingsValues> = {
    branchPrefix: "old/",
    worktreeIdleDays: 14,
    snoozeUntilLimit: true,
    keepAwake: false,
    priceOverrides: [price("a")],
  };
  for (const [name, value] of Object.entries(stored)) store.run(name, JSON.stringify(value));
  db.exec(`
    INSERT INTO favorite_models (agent, model, name) VALUES ('fake', 'b', 'B'), ('fake', 'a/x', 'A');
    INSERT INTO word_list_terms (id, project_id, term, term_key, heard_as, updated)
      VALUES ('w', NULL, 'Whaleshark', 'whaleshark', '["shark"]', 5);
    INSERT INTO saved_settings (name, value, at, count, "by")
      VALUES ('server.snoozeUntilLimit', 'false', 7, 0, 'a'), ('theme', '"dark"', 7, 0, 'a');
  `);
  migrations[40]!.run(db);
  const one = computer(db);
  expect(one.values()).toMatchObject(stored);
  expect(one.models()).toEqual(["b", "a/x"]);
  expect(one.words.merged()).toEqual([
    { id: "w", term: "Whaleshark", heardAs: ["shark"], updated: 5 },
  ]);
  expect(one.onlyHere()).toEqual([]);
  expect(one.kept()).toContainEqual(expect.objectContaining({ name: "theme", value: "dark" }));
  const early = one.kept().filter(({ stamp }) => stamp.at === 0 && stamp.count === 0);
  expect(early.map(({ name }) => name)).toEqual([
    "server.branchPrefix",
    "server.favorites/fake/a/x",
    "server.favorites/fake/b",
    "server.priceOverrides/fake/a",
    "server.snoozeUntilLimit",
    expect.stringMatching(/^server\.words\/[0-9a-f]{32}$/),
  ]);
  const again = one.words.write({ project: null, term: "whaleshark", heardAs: "wale" });
  expect(again.id).toBe("w");
  one.settings.update("person", { branchPrefix: defaultBranchPrefix });
  expect(computer(db).values().branchPrefix).toBe(defaultBranchPrefix);
});

test("branch names start with whaleshark, and with the earlier word where a person chose it", () => {
  const untouched = computer();
  expect(untouched.values().branchPrefix).toBe("whaleshark/");
  expect(untouched.kept()).toEqual([]);
  const chosen = computer();
  chosen.settings.update("person", { branchPrefix: "ws/" });
  expect(computer(chosen.db).values().branchPrefix).toBe("ws/");
  carry(chosen, untouched);
  expect(untouched.values().branchPrefix).toBe("ws/");
});

test("a value of the computer met first replaces that of one met later", () => {
  const one = computer();
  const stamp = { at: 0, count: 0, by: "server-one" };
  one.put([{ name: "server.branchPrefix", value: "one/", stamp }]);
  one.put([{ name: "server.branchPrefix", value: "two/", stamp: firstMetStamp("app") }]);
  expect(one.values().branchPrefix).toBe("two/");
});

test("what was chosen while the clock was days ahead stays, and a later choice replaces it", () => {
  onTestFinished(() => void (at = start));
  at = start + 3 * 24 * 60 * 60 * 1000;
  const { db, settings, favorites, words } = computer();
  settings.update("person", { branchPrefix: "reef/", priceOverrides: [price("large")] });
  favorites.add({ agent: "fake", model: "large", name: "Large" });
  words.write({ project: null, term: "whaleshark", heardAs: ["wale"] });
  at = start;
  const right = computer(db);
  expect(right.values()).toMatchObject({
    branchPrefix: "reef/",
    priceOverrides: [price("large")],
  });
  expect(right.models()).toEqual(["large"]);
  expect(right.words.merged().map(({ term }) => term)).toEqual(["whaleshark"]);
  const other = computer();
  other.settings.update("person", { branchPrefix: "coral/" });
  carry(right, other);
  expect([right, other].map(({ values }) => values().branchPrefix)).toEqual(["coral/", "coral/"]);
  expect(other.models()).toEqual(["large"]);
});

test("kept filters reach subscribed sessions and another computer, including a removal", () => {
  const one = computer();
  const two = computer();
  const entry = {
    name: "forge.issueFilters",
    value: [{ name: "Morning", filter: { sort: "created", labels: ["triage"] } }],
    stamp: { at: start, count: 0, by: "a" },
  };
  one.put([entry]);
  carry(one, two);
  const restored = (settings: SavedSetting[]) =>
    savedSettings["forge.issueFilters"].read(
      settings.findLast((item) => item.name === entry.name)?.value,
    );
  expect(restored(two.sent)).toEqual(entry.value);
  expect(restored(computer(two.db).kept())).toEqual(entry.value);
  const removed = { ...entry, value: [], stamp: { ...entry.stamp, count: 1 } };
  two.put([removed]);
  carry(one, two);
  expect(restored(one.sent)).toEqual([]);
  expect(restored(one.kept())).toEqual([]);
});

test("model names share by source, reject a merged cycle atomically and can stay local", () => {
  const one = computer(),
    two = computer();
  const first = { agent: null, model: "First", countAs: "Second" };
  const second = { agent: "fake", model: "second", countAs: "Last" };
  one.settings.update("person", { modelAliases: [first], priceOverrides: [price("Last")] });
  two.settings.update("person", { modelAliases: [second] });
  carry(one, two);
  expect(one.values().modelAliases).toEqual(expect.arrayContaining([first, second]));
  const old = one.values();
  expect(() =>
    one.settings.update("person", {
      priceOverrides: [],
      modelAliases: [{ ...second, countAs: "first" }],
      changed: { modelAliases: ["fake/second"] },
    }),
  ).toThrow();
  expect(one.values()).toEqual(old);
  one.settings.update("person", { scope: "here", modelAliases: [], priceOverrides: [] });
  carry(one, two);
  expect(two.values().modelAliases).toHaveLength(2);
  expect(one.values().modelAliases).toEqual([]);
  one.settings.follow(["priceOverrides", "modelAliases"]);
  expect(one.values().modelAliases).toHaveLength(2);
  expect(one.values().priceOverrides).toEqual([price("Last")]);
});
