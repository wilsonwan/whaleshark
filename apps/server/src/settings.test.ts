import {
  entityKinds,
  maxSettingsBytes,
  settingsEntityId,
  settingsUpdateParamsSchema,
  type DirectoryChanged,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import {
  defaultSettings,
  Settings,
  settingChange,
  type SettingsAgent,
  type SettingsResult,
} from "./settings.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { memoryDatabase } from "./test-connection.ts";

function setup(
  db = memoryDatabase(),
  containsToken: (text: string) => boolean = () => false,
  platform?: NodeJS.Platform,
) {
  const directory = new Directory();
  const logs: string[] = [];
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const settings = new Settings({
    platform,
    saved: new SavedSettings(db, () => Date.now()),
    db,
    directory,
    containsToken,
    log: (line) => logs.push(line),
  });
  return { db, directory, logs, changes, settings };
}

const stored = (db: ReturnType<typeof memoryDatabase>) =>
  db.prepare("SELECT name, value FROM settings ORDER BY name").all();

test("a shell stays on one computer across restarts, even while missing", () => {
  const db = memoryDatabase();
  const first = setup(db, undefined, "win32");
  first.settings.load();
  expect(first.settings.values.windowsShell).toBe("auto");
  const found = {
    pwsh: "C:\\Programs\\pwsh.exe",
    powershell: null,
    "git-bash": "C:\\Git\\bin\\bash.exe",
    effective: "pwsh" as const,
  };
  first.settings.shellsChecked(found);
  const { agent } = proposal();
  expect(() => first.settings.update(agent, { windowsShell: "pwsh" })).toThrow("unavailable");
  expect(() => first.settings.read(agent.scrub, ["windowsShell"])).toThrow("private");

  first.settings.update("person", { windowsShell: "git-bash", scope: "everywhere" });
  expect(stored(db)).toEqual([{ name: "windowsShell", value: '"git-bash"' }]);
  const again = setup(db, undefined, "win32");
  again.settings.load();
  again.settings.shellsChecked({ ...found, "git-bash": null });
  expect(again.directory.get("settings", "machine")?.data).toMatchObject({
    windowsShell: "git-bash",
    windowsShells: { effective: "pwsh" },
    onlyHere: [],
  });
  for (const windowsShell of ["git-bash", "powershell", "C:\\bad.exe", "other"]) {
    expect(() =>
      again.settings.update("person", { windowsShell: windowsShell as "git-bash" }),
    ).toThrow();
    expect(again.settings.values.windowsShell).toBe("git-bash");
  }
  const other = setup(undefined, undefined, "linux");
  other.settings.load();
  expect(other.settings.values.windowsShell).toBeUndefined();
  expect(() => other.settings.update("person", { windowsShell: "auto" })).toThrow();
  again.settings.update("person", { windowsShell: "auto" });
  expect(stored(db)).toEqual([{ name: "windowsShell", value: '"auto"' }]);
});

test("stored session and configured agent writers still load alongside API writers", () => {
  const { db } = setup();
  const store = db.prepare(
    "INSERT OR REPLACE INTO settings (name, value) VALUES ('titleWriter', ?)",
  );
  for (const choice of [
    null,
    { agent: "fake", model: null, thinkingLevel: null },
    { agent: "fake", model: "large", thinkingLevel: "high" },
    "api",
  ]) {
    store.run(JSON.stringify(choice));
    const { settings, logs } = setup(db);
    settings.load();
    expect(settings.values.titleWriter).toEqual(choice);
    expect(logs).toEqual([]);
  }
});

describe("the defaults", () => {
  test("an empty table gives full access and asking about trust, and puts the one entity", () => {
    const { settings, directory, changes, logs } = setup();
    settings.load();
    expect(settings.values).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    expect(defaultSettings).toEqual(settings.values);
    expect(directory.get("settings", settingsEntityId)?.data).toEqual({
      ...settings.values,
      onlyHere: [],
    });
    expect(changes).toHaveLength(1);
    expect(logs).toEqual([]);
  });

  test("the values before a load are the defaults", () => {
    expect(setup().settings.values).toEqual(defaultSettings);
  });

  test("the entity is the one with the id machine", () => {
    expect(settingsEntityId).toBe("machine");
  });
});

describe("an update", () => {
  test("automatic archive settings survive restart and unrelated changes from an older app", () => {
    const { db, settings } = setup();
    settings.load();
    const rules = {
      archiveInactive: true,
      archiveIdleDays: 365,
      archiveKeepPullRequests: true,
      archiveOnClose: true,
    };
    settings.update("person", rules);
    settings.update("person", { archiveAfterMerge: "week" });
    const next = setup(db);
    next.settings.load();
    expect(next.settings.values).toMatchObject({ ...rules, archiveAfterMerge: "week" });
    expect(next.logs).toEqual([]);
  });

  test("it stores each setting given, changes the directory once and logs a line for each", () => {
    const { settings, db, directory, changes, logs } = setup();
    settings.load();
    settings.update("person", {
      defaultPermissionMode: "accept-edits",
      defaultProjectTrust: "trusted",
    });
    expect(settings.values).toEqual({
      defaultPermissionMode: "accept-edits",
      defaultProjectTrust: "trusted",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    expect(stored(db)).toEqual([
      { name: "defaultPermissionMode", value: '"accept-edits"' },
      { name: "defaultProjectTrust", value: '"trusted"' },
    ]);
    expect(changes).toHaveLength(2);
    expect(changes.at(-1)?.entities).toEqual([
      {
        kind: "settings",
        id: settingsEntityId,
        seq: directory.seq,
        data: {
          defaultPermissionMode: "accept-edits",
          defaultProjectTrust: "trusted",
          newSessionAgent: null,
          titleWriter: null,
          titleInstructions: "",
          worktreeFolder: null,
          projectsFolder: null,
          branchPrefix: "whaleshark/",
          branchNaming: "prefix",
          branchInstructions: "",
          gitTextStyle: "repository",
          gitTextRules: "",
          pullRequestTemplate: true,
          dropAgentCredit: false,
          gitAutoPull: false,
          subagentDepth: 4,
          subagentsRunning: 4,
          subagentFailures: 3,
          continueAfterLimit: false,
          snoozeUntilLimit: false,
          archiveAfterMerge: "off",
          archiveInactive: false,
          archiveIdleDays: 7,
          archiveKeepPullRequests: false,
          archiveOnClose: false,
          worktreeSweep: false,
          worktreeIdleDays: 14,
          agentBrowserAccess: true,
          allowPortForwardStreams: true,
          discoverSessionPorts: true,
          agentSettingsAccess: "default",
          agentAnswerScope: "started",
          agentPreferences: {},
          onlyModels: {},
          agentDetails: {},
          onlyHere: [],
          quickReplies: {},
          usageSources: {},
          promptSuggestions: true,
          keepAwake: true,
          keepRecord: true,
          updateByItself: true,
          updateAgents: false,
          checkAgentUpdates: true,
        },
      },
    ]);
    expect(logs).toEqual([
      "Set the setting defaultPermissionMode to accept-edits",
      "Set the setting defaultProjectTrust to trusted",
    ]);
  });

  test("a setting not given keeps its value, and a second update replaces the stored row", () => {
    const { settings, db, logs } = setup();
    settings.load();
    settings.update("person", { defaultProjectTrust: "untrusted" });
    expect(settings.values).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "untrusted",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    expect(logs).toEqual(["Set the setting defaultProjectTrust to untrusted"]);
    settings.update("person", { defaultProjectTrust: "ask" });
    expect(stored(db)).toEqual([{ name: "defaultProjectTrust", value: '"ask"' }]);
  });

  test("all the settings are written in one transaction: a failure keeps none and changes nothing", () => {
    const { settings, db, directory, logs } = setup();
    settings.load();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON settings WHEN NEW.name = 'defaultProjectTrust' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    const seq = directory.seq;
    expect(() =>
      settings.update("person", { defaultPermissionMode: "ask", defaultProjectTrust: "trusted" }),
    ).toThrow(/disk full/);
    expect(stored(db)).toEqual([]);
    expect(settings.values).toEqual(defaultSettings);
    expect(directory.seq).toBe(seq);
    expect(logs).toEqual([]);
    expect(db.isTransaction).toBe(false);
  });

  test("a new server reads what an update stored", () => {
    const first = setup();
    first.settings.load();
    first.settings.update("person", {
      defaultPermissionMode: "auto",
      defaultProjectTrust: "untrusted",
    });
    const next = setup(first.db);
    next.settings.load();
    expect(next.settings.values).toEqual({
      defaultPermissionMode: "auto",
      defaultProjectTrust: "untrusted",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    expect(next.logs).toEqual([]);
  });
});

describe("the agent and model of new sessions", () => {
  const chosen = { agent: "fake", model: "fake-small", thinkingLevel: "high", fast: true };

  test("are stored, published and read again, and null clears them", () => {
    const { settings, db, directory, logs } = setup();
    settings.load();
    expect(settings.values.newSessionAgent).toBeNull();
    settings.update("person", { newSessionAgent: chosen });
    expect(stored(db)).toEqual([{ name: "newSessionAgent", value: JSON.stringify(chosen) }]);
    expect(directory.get("settings", settingsEntityId)?.data).toMatchObject({
      newSessionAgent: chosen,
    });
    expect(logs).toEqual(["Set the setting newSessionAgent"]);
    const next = setup(db);
    next.settings.load();
    expect(next.settings.values.newSessionAgent).toEqual(chosen);
    next.settings.update("person", { newSessionAgent: null });
    expect(next.settings.values.newSessionAgent).toBeNull();
    expect(stored(db)).toEqual([{ name: "newSessionAgent", value: "null" }]);
  });

  test("may be an agent with its own default model", () => {
    const { settings } = setup();
    settings.load();
    const own = { agent: "fake", model: null, thinkingLevel: null, fast: false };
    settings.update("person", { newSessionAgent: own });
    expect(settings.values.newSessionAgent).toEqual(own);
  });

  test.each([
    ["no agent", { ...chosen, agent: "" }],
    ["a model id with a space", { ...chosen, model: "fake small" }],
    ["a level that is too long", { ...chosen, thinkingLevel: "l".repeat(33) }],
    ["a level without a model", { ...chosen, model: null, fast: false }],
    ["fast mode without a model", { ...chosen, model: null, thinkingLevel: null }],
    ["a missing part", { agent: "fake", model: "fake-small" }],
    ["a part it does not know", { ...chosen, mode: "ask" }],
  ])("are refused with %s, and the value stays", (_, value) => {
    const { settings, db } = setup();
    settings.load();
    settings.update("person", { newSessionAgent: chosen });
    expect(() => settings.update("person", { newSessionAgent: value as typeof chosen })).toThrow(
      "Invalid settings",
    );
    expect(settings.values.newSessionAgent).toEqual(chosen);
    expect(stored(db)).toHaveLength(1);
  });
});

describe("how branches are named", () => {
  test("is stored with the instructions, and each change keeps the others", () => {
    const { settings, db, logs } = setup();
    settings.load();
    const branchInstructions = "Start with the issue number.\n\tThen a description.";
    settings.update("person", { branchNaming: "custom", branchInstructions });
    settings.update("person", { branchNaming: "semantic" });
    const next = setup(db);
    next.settings.load();
    expect(next.settings.values).toMatchObject({
      branchPrefix: "whaleshark/",
      branchNaming: "semantic",
      branchInstructions,
    });
    expect(logs.join()).not.toContain("issue number");
  });
});

describe("a call with a bad value", () => {
  test.each([
    ["an unknown way to name branches", { branchNaming: "random" }],
    ["branch instructions over 480 bytes", { branchInstructions: "é".repeat(241) }],
    ["branch instructions with a control character", { branchInstructions: "a\u001bb" }],
    ["a mode off the ladder", { defaultPermissionMode: "plan" }],
    ["a trust it does not know", { defaultProjectTrust: "sometimes" }],
    ["a name it does not know", { defaultPermissionMode: "ask", defaultColour: "blue" }],
    ["one good and one bad value", { defaultPermissionMode: "ask", defaultProjectTrust: "plan" }],
    ["nothing", {}],
  ])("is refused by the schema as a whole: %s", (_, params) => {
    expect(settingsUpdateParamsSchema.safeParse(params).success).toBe(false);
  });
});

describe("a stored value the server does not know", () => {
  const store = (db: ReturnType<typeof memoryDatabase>, name: string, value: string) =>
    db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run(name, value);

  test.each([
    ["a mode off the ladder", "defaultPermissionMode", '"plan"'],
    ["text that is not JSON", "defaultPermissionMode", "full access"],
    ["a value of another type", "defaultProjectTrust", "3"],
    ["a trust it does not know", "defaultProjectTrust", '"sometimes"'],
  ])("%s gets the default, with one line naming the setting", (_, name, value) => {
    const db = memoryDatabase();
    store(db, name, value);
    store(
      db,
      name === "defaultPermissionMode" ? "defaultProjectTrust" : "defaultPermissionMode",
      name === "defaultPermissionMode" ? '"trusted"' : '"ask"',
    );
    const { settings, logs } = setup(db);
    settings.load();
    expect(settings.values).toEqual({
      ...defaultSettings,
      ...(name === "defaultPermissionMode"
        ? { defaultProjectTrust: "trusted" }
        : { defaultPermissionMode: "ask" }),
    });
    expect(logs).toEqual([
      `The stored setting ${name} holds a value this server does not know, so it uses the default`,
    ]);
  });

  test("a row of a name it does not know is left alone, with no line", () => {
    const db = memoryDatabase();
    store(db, "defaultColour", '"blue"');
    const { settings, logs } = setup(db);
    settings.load();
    expect(settings.values).toEqual(defaultSettings);
    expect(logs).toEqual([]);
    expect(stored(db)).toEqual([{ name: "defaultColour", value: '"blue"' }]);
  });
});

describe("the models an agent is limited to", () => {
  const only = { codex: ["large"], opencode: [] };

  test("stay when an app that does not know them saves the agents, also after a restart", () => {
    const { db, settings } = setup();
    settings.load();
    settings.update("person", { onlyModels: only });
    settings.update("person", { agentPreferences: { codex: { hidden: ["small"] } } });
    expect(settings.values.onlyModels).toEqual(only);
    const later = setup(db).settings;
    later.load();
    expect(later.values).toMatchObject({
      onlyModels: only,
      agentPreferences: { codex: { hidden: ["small"] } },
    });
  });

  test("are not read by an app that does not know them, which still reads every other setting", () => {
    const { settings } = setup();
    settings.load();
    settings.update("person", { onlyModels: only, keepAwake: false });
    const older = entityKinds.settings.data.omit({ onlyModels: true });
    const { onlyModels, ...others } = settings.values;
    expect(onlyModels).toEqual(only);
    expect(older.parse(settings.values)).toEqual(older.parse(others));
    expect(older.parse(settings.values)).toMatchObject({ keepAwake: false, agentPreferences: {} });
  });

  test("are at most 500 for an agent and 32 KiB in all", () => {
    const { settings } = setup();
    settings.load();
    const ids = (count: number, length: number) =>
      Array.from({ length: count }, (_, i) => String(i).padStart(length, "m"));
    settings.update("person", { onlyModels: { codex: ids(500, 40) } });
    for (const list of [ids(501, 4), ids(400, 100)])
      expect(() => settings.update("person", { onlyModels: { codex: list } })).toThrow(
        "Invalid settings",
      );
    expect(settings.values.onlyModels?.codex).toHaveLength(500);
  });
});

test("title instructions persist independently, stay private and clear on blank text", () => {
  const { db, settings, logs, directory } = setup();
  settings.load();
  const titleInstructions = "🌊".repeat(499) + "\n\té";
  settings.update("person", { titleInstructions });
  expect(directory.get("settings", settingsEntityId)?.data.titleInstructions).toBe(
    titleInstructions,
  );
  for (const invalid of [titleInstructions + "!", "a\r", "\u0085", "\0"])
    expect(() => settings.update("person", { titleInstructions: invalid })).toThrow(
      "Invalid settings",
    );
  expect(() => settings.read((text) => text, ["titleInstructions"])).toThrow("private");
  expect(settings.read((text) => text).some(({ name }) => name === "titleInstructions")).toBe(
    false,
  );
  settings.update("person", { gitTextRules: "Mention the ticket." });
  expect(logs.join("\n")).not.toContain("🌊");
  const later = setup(db).settings;
  later.load();
  expect(later.values.titleInstructions).toBe(titleInstructions);
  for (const blank of [" \n\t ", ""]) {
    later.update("person", { titleInstructions: "All caps." });
    later.update("person", { titleInstructions: blank });
    const again = setup(db).settings;
    again.load();
    expect(again.values).toMatchObject({
      titleInstructions: "",
      gitTextRules: "Mention the ticket.",
    });
  }
});

test("the rules for commits and pull requests are kept, and never stand in the log", () => {
  const { db, settings, logs } = setup();
  settings.load();
  const own = {
    gitTextStyle: "custom",
    gitTextRules: "Start every title with TEA:\n\tIn English.",
    pullRequestTemplate: false,
    dropAgentCredit: true,
  } as const;
  settings.update("person", own);
  expect(logs).toHaveLength(4);
  expect(logs.join("\n")).not.toContain("TEA:");
  for (const gitTextRules of ["é".repeat(1001), "a\u0000"])
    expect(() => settings.update("person", { gitTextRules })).toThrow("Invalid settings");
  const later = setup(db).settings;
  later.load();
  expect(later.values).toMatchObject(own);
});

describe("the entity's size", () => {
  test("its data, with the longest values the entity allows, takes far less than the 64 KiB it may", () => {
    const data = { defaultPermissionMode: "m".repeat(64), defaultProjectTrust: "untrusted" };
    expect(maxSettingsBytes).toBe(64 * 1024);
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(maxSettingsBytes);
  });
});

test("an oversized stored override is ignored without logging its contents", () => {
  const { db, settings, logs } = setup();
  const price = {
    agent: null,
    model: "private-id",
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
  };
  db.prepare("INSERT INTO settings(name,value) VALUES ('priceOverrides',?)").run(
    JSON.stringify([price]).padEnd(maxSettingsBytes + 1),
  );
  settings.load();
  expect(settings.values.priceOverrides).toBeUndefined();
  expect(logs).toHaveLength(1);
  expect(logs[0]).not.toContain(price.model);
});

test("cleanup settings persist, reach the directory together and survive a failed update", () => {
  const { settings, changes, db } = setup();
  settings.load();
  const values = { worktreeIdleDays: 365, worktreeSweep: true };
  settings.update("person", values);
  expect(changes.at(-1)?.entities).toMatchObject([{ kind: "settings", data: values }]);
  const again = setup(db).settings;
  again.load();
  expect(again.values).toMatchObject(values);
  db.exec(
    "CREATE TEMP TRIGGER reject_change BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT, 'refused'); END",
  );
  expect(() => settings.update("person", { worktreeSweep: false })).toThrow("refused");
  expect(settings.values).toMatchObject(values);
  expect(changes).toHaveLength(2);
});

test.each([
  ["subagentDepth", 8],
  ["subagentsRunning", 16],
  ["subagentFailures", 10],
] as const)("%s accepts only whole numbers within its range and persists", (name, max) => {
  const { db, settings } = setup();
  for (const value of [0, 1.5, max + 1, "1"])
    expect(settingsUpdateParamsSchema.safeParse({ [name]: value }).success).toBe(false);
  for (const value of [1, max]) {
    settings.update("person", settingsUpdateParamsSchema.parse({ [name]: value }));
    const reloaded = setup(db);
    reloaded.settings.load();
    expect(reloaded.directory.get("settings", settingsEntityId)?.data).toMatchObject({
      [name]: value,
    });
  }
});

test("the computer browser default persists across unrelated writes and a restart", () => {
  const first = setup();
  first.settings.load();
  first.settings.update("person", { agentBrowserAccess: false });
  first.settings.update("person", { discoverSessionPorts: false });
  const next = setup(first.db);
  next.settings.load();
  expect(next.settings.values.agentBrowserAccess).toBe(false);
});

test("discovery defaults on and persists on this computer independently from forwarding", () => {
  const { db, settings } = setup();
  settings.load();
  expect(settings.values.discoverSessionPorts).toBe(true);
  settings.update("person", { discoverSessionPorts: false });
  expect(stored(db)).toEqual([{ name: "discoverSessionPorts", value: "false" }]);
  const next = setup(db);
  next.settings.load();
  expect(next.directory.get("settings", "machine")?.data).toMatchObject({
    discoverSessionPorts: false,
    agentBrowserAccess: true,
    allowPortForwardStreams: true,
  });
  next.settings.update("person", { discoverSessionPorts: true, allowPortForwardStreams: false });
  expect(next.settings.values).toMatchObject({
    discoverSessionPorts: true,
    allowPortForwardStreams: false,
  });
  db.prepare("UPDATE settings SET value = 'invalid' WHERE name = 'discoverSessionPorts'").run();
  const bad = setup(db);
  bad.settings.load();
  expect(bad.settings.values.discoverSessionPorts).toBe(false);
  expect(bad.logs).toContain(
    "The stored discoverSessionPorts value is invalid, so discovery is off",
  );
});

test("forwarding is on without a row and stores only a changed switch across loads", () => {
  const first = setup();
  first.settings.load();
  expect(stored(first.db)).toEqual([]);
  for (const allowPortForwardStreams of [false, true]) {
    first.settings.update("person", { allowPortForwardStreams });
    expect(stored(first.db)).toEqual([
      { name: "allowPortForwardStreams", value: JSON.stringify(allowPortForwardStreams) },
    ]);
    const next = setup(first.db);
    next.settings.load();
    expect(next.directory.get("settings", "machine")?.data).toEqual({
      ...defaultSettings,
      onlyHere: [],
      allowPortForwardStreams,
    });
    expect(next.logs).toEqual([]);
  }
});

test.each(["not-json", '"private value"', "0", "null", "true" + " ".repeat(maxSettingsBytes)])(
  "an invalid forwarding switch fails closed without logging the stored value",
  (value) => {
    const { db, settings, logs, directory } = setup();
    db.prepare("INSERT INTO settings(name,value) VALUES ('allowPortForwardStreams',?)").run(value);
    settings.load();
    expect(directory.get("settings", "machine")?.data).toEqual({
      ...defaultSettings,
      onlyHere: [],
      allowPortForwardStreams: false,
    });
    expect(logs).toEqual([
      "The stored allowPortForwardStreams value is invalid, so port forwarding is off",
    ]);
  },
);

test.each([
  ["agentAnswerScope", "any", "started"],
  ["agentSettingsAccess", "widened", "default"],
])("%s alone persists and unknown stored values fail closed", (name, enabled, fallback) => {
  const { settings, db } = setup();
  const params = settingsUpdateParamsSchema.parse({ [name]: enabled });
  settings.update("person", params);
  const next = setup(db);
  next.settings.load();
  expect(next.settings.values).toMatchObject(params);
  expect(settingsUpdateParamsSchema.safeParse({ [name]: "unknown" }).success).toBe(false);
  db.prepare("UPDATE settings SET value=? WHERE name=?").run('"unknown"', name);
  const again = setup(db);
  again.settings.load();
  expect(again.settings.values).toMatchObject({ [name]: fallback });
  expect(again.logs.join(" ")).not.toContain("unknown");
});

function proposal(containsToken?: (text: string) => boolean) {
  const h = setup(undefined, containsToken);
  let resolve!: (result: SettingsResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<SettingsResult>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  const answer = { promise, resolve, reject };
  const commit = vi.fn((write: () => void) => write());
  const check = vi.fn<() => void>();
  const scrub = vi.fn((text: string) => text);
  const confirm = vi.fn<SettingsAgent["confirm"]>(() => answer.promise);
  const agent = { session: "a", check, scrub, confirm, commit, now: () => 0 };
  const apply = () => confirm.mock.calls[0]![2](commit);
  return { ...h, agent, answer, apply };
}

const price = { agent: "test", model: "large", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };

test("missing and malformed rules grant neither direct changes nor proposals", () => {
  for (const widened of [false, true]) {
    for (const rule of [
      undefined,
      {},
      { access: "agent" },
      { access: "agent", confirm: 1 },
      { access: "widenable", confirm: false },
      { access: "widenable" },
      { access: "unknown", confirm: true },
      { confirm: false },
    ])
      expect(settingChange(rule, widened)).toBeUndefined();
  }
});

test("a caller is checked before validation and again when the decision arrives", async () => {
  const { settings, agent, apply, answer, db } = proposal();
  agent.check.mockImplementationOnce(() => {
    throw new Error("no caller");
  });
  expect(() => settings.update(agent, {})).toThrow("no caller");
  expect(() => settings.update(agent, {})).toThrow("Invalid settings");
  expect(() => settings.update(agent, defaultSettings)).toThrow("Too many settings");
  expect(agent.confirm).not.toHaveBeenCalled();
  const pending = settings.update(agent, { worktreeSweep: true });
  agent.check.mockImplementationOnce(() => {
    throw new Error("turn over");
  });
  expect(apply).toThrow("turn over");
  answer.reject(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
  expect(stored(db)).toEqual([]);
  expect(agent.commit).not.toHaveBeenCalled();
});

test("a no-op does not publish, commit, log or ask", () => {
  const { settings, agent, changes, logs, db } = proposal();
  expect(settings.update(agent, { worktreeFolder: null, priceOverrides: [] })).toEqual({
    updated: [],
  });
  expect(stored(db)).toEqual([]);
  expect(changes).toEqual([]);
  expect(logs).toEqual([]);
  expect(agent.commit).not.toHaveBeenCalled();
  expect(agent.confirm).not.toHaveBeenCalled();
});

test("the pending batch owns its price rows and logs only names on approval", async () => {
  const { settings, agent, apply, answer, db, logs } = proposal();
  settings.update("person", { agentSettingsAccess: "widened" });
  logs.length = 0;
  const values = { priceOverrides: [{ ...price }], defaultProjectTrust: "trusted" as const };
  const pending = settings.update(agent, values);
  values.priceOverrides[0]!.model = "different";
  answer.resolve(apply());
  expect(await pending).toEqual({ updated: ["defaultProjectTrust", "priceOverrides"] });
  expect(stored(db)).toContainEqual({ name: "priceOverrides", value: JSON.stringify([price]) });
  expect(logs).toEqual(["Set the setting defaultProjectTrust", "Set the setting priceOverrides"]);
  expect(apply).toThrow("expired");
  expect(agent.commit).toHaveBeenCalledOnce();
});

test("an earlier settlement cannot release or apply a later proposal", async () => {
  const { settings, agent, apply, answer } = proposal();
  const first = settings.update(agent, { worktreeSweep: true });
  answer.resolve(apply());
  const next = proposal();
  const second = settings.update(next.agent, { worktreeSweep: false });
  await first;
  expect(apply).toThrow("expired");
  expect(() => settings.update(agent, { worktreeSweep: false })).toThrow("already open");
  next.answer.resolve(next.apply());
  expect(await second).toEqual({ updated: ["worktreeSweep"] });
});

test("the decision expires even if the submitted value has already changed back", async () => {
  const { settings, agent, apply, answer } = proposal();
  const pending = settings.update(agent, { worktreeSweep: true });
  settings.update("person", { worktreeSweep: true });
  settings.update("person", { worktreeSweep: false });
  expect(agent.confirm.mock.calls[0]![1].aborted).toBe(true);
  expect(apply).toThrow("expired");
  answer.reject(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
  expect(agent.commit).not.toHaveBeenCalled();
});

test("approval compares the latest stored values to the ones shown", async () => {
  const { settings, agent, apply, answer, db } = proposal();
  const pending = settings.update(agent, { worktreeFolder: "/requested" });
  db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run("worktreeFolder", '"/other"');
  settings.load();
  expect(apply).toThrow("proposal changed");
  answer.reject(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
  expect(agent.commit).not.toHaveBeenCalled();
});

test("a failed request can be retried and a changed approval cannot be reused", async () => {
  const { settings, agent, answer, db } = proposal();
  agent.confirm.mockImplementationOnce(() => {
    throw new Error("full");
  });
  expect(() => settings.update(agent, { worktreeSweep: true })).toThrow("full");
  const pending = settings.update(agent, { worktreeSweep: true });
  const apply = agent.confirm.mock.calls[1]![2];
  answer.resolve(apply(agent.commit));
  await pending;
  expect(stored(db)).toEqual([{ name: "worktreeSweep", value: "true" }]);
  expect(() => apply(agent.commit)).toThrow("expired");
});

test("expired charges stay discarded when the clock moves back", async () => {
  const { settings, agent } = proposal();
  for (let i = 1; i <= 10; i++) await settings.update(agent, { worktreeIdleDays: i });
  await settings.update(
    { ...agent, session: "other", now: () => 3600000 },
    { worktreeIdleDays: 11 },
  );
  expect(settings.update(agent, { worktreeIdleDays: 12 })).toEqual({
    updated: ["worktreeIdleDays"],
  });
});

test("each price field, its encoding, the result and the notice are checked before committing", () => {
  for (const privateText of [
    price.agent,
    price.model,
    JSON.stringify([price]),
    '{"updated":["priceOverrides"]}',
    "Changed the setting priceOverrides.",
  ]) {
    const { settings, agent, db } = proposal();
    agent.scrub.mockImplementation((text) => (text === privateText ? "[secret]" : text));
    expect(() => settings.update(agent, { priceOverrides: [price] })).toThrow("private text");
    expect(agent.commit).not.toHaveBeenCalled();
    expect(stored(db)).toEqual([]);
  }
});

test.each(["input", "details"])(
  "the approval %s is checked both before and after waiting",
  async (part) => {
    const { settings, agent, apply, answer } = proposal();
    const protect = (text: string) =>
      text.startsWith(part === "input" ? '[{"name":' : '{"kind":"approval"') ? "[secret]" : text;
    agent.scrub.mockImplementation(protect);
    expect(() => settings.update(agent, { worktreeSweep: true })).toThrow("private text");
    expect(agent.confirm).not.toHaveBeenCalled();
    agent.scrub.mockImplementation((text) => text);
    const pending = settings.update(agent, { worktreeSweep: true });
    agent.scrub.mockImplementation(protect);
    expect(apply).toThrow("private text");
    answer.reject(new Error("closed"));
    await expect(pending).rejects.toThrow("closed");
    expect(agent.commit).not.toHaveBeenCalled();
  },
);

test("settings check live grants on reads, client updates and both sides of a decision", async () => {
  let live = true;
  const { settings, agent, answer, apply, changes, logs, db } = proposal(
    (text) => live && text.includes("dummyValue"),
  );
  const values = { worktreeFolder: "/dummyValue" };
  expect(() => settings.update("person", values)).toThrow("private text");
  expect(() => settings.update(agent, values)).toThrow("private text");
  expect(agent.confirm).not.toHaveBeenCalled();
  live = false;
  const pending = settings.update(agent, values);
  live = true;
  expect(apply).toThrow("private text");
  answer.reject(new Error("closed"));
  await expect(pending).rejects.toThrow("closed");
  expect(stored(db)).toEqual([]);
  expect(changes).toEqual([]);
  expect(logs).toEqual([]);
  live = false;
  settings.update("person", values);
  live = true;
  expect(() => settings.read(agent.scrub)).toThrow("private text");
  expect(() => settings.update(agent, { worktreeFolder: null })).toThrow("private text");
});

test("a client writing the same price does not invalidate a pending decision", async () => {
  const { settings, agent, answer, apply } = proposal();
  settings.update("person", { priceOverrides: [price] });
  const pending = settings.update(agent, {
    priceOverrides: [{ ...price, input: 2 }],
    worktreeSweep: true,
  });
  settings.update("person", { priceOverrides: [{ ...price, cacheRead: -0 }] });
  expect(agent.confirm.mock.calls[0]![1].aborted).toBe(false);
  answer.resolve(apply());
  expect(await pending).toEqual({ updated: ["priceOverrides", "worktreeSweep"] });
});

test.each(["linux", "darwin", "win32"] as const)(
  "folder settings match the %s host",
  (platform) => {
    const db = memoryDatabase();
    const directory = new Directory();
    const open = () =>
      new Settings({
        platform,
        db,
        directory,
        saved: new SavedSettings(db, Date.now),
        containsToken: () => false,
        log: () => {},
      });
    try {
      const settings = open();
      settings.load();
      const windows = platform === "win32";
      const wrong = windows ? ["//s/share", "/\\s\\share", "/tmp"] : ["D:\\Worktrees", "d:/Code"];
      const local = windows ? "D:\\Worktrees" : "/srv/worktrees";
      const before = stored(db);
      for (const path of wrong) {
        for (const change of [{ worktreeFolder: path }, { projectsFolder: path }])
          expect(() => settings.update("person", change)).toThrow(
            windows ? /Windows drive/ : /POSIX/,
          );
      }
      expect(stored(db)).toEqual(before);
      settings.update("person", { worktreeFolder: local, projectsFolder: "~\\Code" });
      expect(settings.values.projectsFolder).toBe("~/Code");
      const savedFolder = () =>
        db.prepare("SELECT value FROM settings WHERE name='projectsFolder'").get()?.value;
      expect(savedFolder()).toBe(JSON.stringify("~/Code"));
      for (const [input, expected] of [
        ["~\\Code\\tools", "~/Code/tools"],
        ["~/a\\b", "~/a\\b"],
        ["~\\" + "é".repeat(2047), "~/" + "é".repeat(2047)],
      ] as const) {
        settings.update("person", { projectsFolder: input });
        expect(settings.values.projectsFolder).toBe(expected);
        expect(savedFolder()).toBe(JSON.stringify(expected));
        expect(directory.get("settings", settingsEntityId)?.data.projectsFolder).toBe(expected);
        const again = open();
        again.load();
        expect(again.values).toMatchObject({ worktreeFolder: local, projectsFolder: expected });
      }
      for (const path of ["~", "~\\", "~/", "~\\" + "é".repeat(2047) + "x"])
        expect(() => settings.update("person", { projectsFolder: path })).toThrow();
      expect(() => settings.update("person", { worktreeFolder: "~\\Code" })).toThrow();
      settings.update("person", { projectsFolder: null });
      expect(settings.values.projectsFolder).toBeNull();
      settings.update("person", { projectsFolder: "~/Code" });
      db.prepare("UPDATE settings SET value=? WHERE name='projectsFolder'").run(
        JSON.stringify("~\\Code\\tools"),
      );
      const legacy = open();
      legacy.load();
      expect(legacy.values.projectsFolder).toBe("~/Code/tools");
      legacy.update("person", { projectsFolder: "~\\Code\\tools" });
      expect(savedFolder()).toBe(JSON.stringify("~/Code/tools"));
      db.prepare(
        "UPDATE settings SET value=? WHERE name IN ('worktreeFolder','projectsFolder')",
      ).run(JSON.stringify(wrong[0]));
      const moved = open();
      moved.load();
      expect(moved.values).toMatchObject({ worktreeFolder: null, projectsFolder: null });
    } finally {
      db.close();
    }
  },
);
