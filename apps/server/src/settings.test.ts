import {
  maxSettingsBytes,
  settingsEntityId,
  settingsUpdateParamsSchema,
  type DirectoryChanged,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { defaultSettings, Settings } from "./settings.ts";
import { memoryDatabase } from "./test-connection.ts";

function setup(db = memoryDatabase()) {
  const directory = new Directory();
  const logs: string[] = [];
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const settings = new Settings({ db, directory, log: (line) => logs.push(line) });
  return { db, directory, logs, changes, settings };
}

const stored = (db: ReturnType<typeof memoryDatabase>) =>
  db.prepare("SELECT name, value FROM settings ORDER BY name").all();

describe("the defaults", () => {
  test("an empty table gives full access and asking about trust, and puts the one entity", () => {
    const { settings, directory, changes, logs } = setup();
    settings.load();
    expect(settings.values).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      worktreeFolder: null,
      branchPrefix: "ws/",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
    });
    expect(defaultSettings).toEqual(settings.values);
    expect(directory.get("settings", settingsEntityId)?.data).toEqual(settings.values);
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
      worktreeFolder: null,
      branchPrefix: "ws/",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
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
          worktreeFolder: null,
          branchPrefix: "ws/",
          subagentDepth: 4,
          subagentsRunning: 4,
          subagentFailures: 3,
          continueAfterLimit: false,
          snoozeUntilLimit: false,
          worktreeSweep: false,
          worktreeIdleDays: 14,
          allowPortForwardStreams: true,
          agentSettingsAccess: "default",
          agentAnswerScope: "started",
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
      worktreeFolder: null,
      branchPrefix: "ws/",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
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
      worktreeFolder: null,
      branchPrefix: "ws/",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
    });
    expect(next.logs).toEqual([]);
  });
});

describe("a call with a bad value", () => {
  test.each([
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
