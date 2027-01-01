import {
  encodeMessage,
  maxSavedSettingNameBytes,
  maxSavedSettings,
  maxSavedSettingsBytes,
  maxSavedSettingValueBytes,
  type SavedSetting,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { memoryDatabase, setupConnection, setupHandlers } from "../test-connection.ts";
import { SavedSettingsKeeper } from "./keeper.ts";

const day = 24 * 60 * 60 * 1000;
const start = 1_790_000_000_000;

function setup(at = start, db = memoryDatabase()) {
  let now = at;
  return {
    db,
    keeper: new SavedSettingsKeeper(db, () => now),
    setClock: (next: number) => (now = next),
  };
}

const setting = (name: string, value: unknown, at = start, count = 0, by = "a"): SavedSetting => ({
  name,
  value,
  stamp: { at, count, by },
});

test("a server offering folder pins returns their order through saved settings", () => {
  const { sent, hello, request } = setupConnection();
  expect(sent[0]).toMatchObject({
    type: "hello",
    features: expect.arrayContaining(["folder-pins", "saved-settings"]) as unknown,
  });
  hello();
  const order = setting(
    "sidebar.pinnedFolders",
    ["project:b\nshared:folder:notes", "project:a"],
    Date.now(),
  );
  request(1, "savedSettings.put", { settings: [order] });
  expect(sent.at(-1)).toMatchObject({ type: "reply", id: 1, result: { refused: [] } });
  request(2, "savedSettings.subscribe", {});
  expect(sent.at(-1)).toMatchObject({ type: "reply", id: 2, result: { settings: [order] } });
});

test("manual folder positions survive a restart and a change of pins from an older client", () => {
  const { sent } = setupConnection();
  expect(sent[0]).toMatchObject({
    type: "hello",
    features: expect.arrayContaining(["folder-order", "saved-settings"]) as unknown,
  });
  const { keeper, db } = setup();
  const manual = [
    setting("sidebar.folderOrder", ["project:b\nshared:folder:notes", "project:a"]),
    setting("sidebar.folderOrderMode", "manual"),
  ];
  expect(keeper.put(manual).refused).toEqual([]);
  const pins = setting("sidebar.pinnedFolders", ["project:a"], start + 1);
  expect(keeper.put([pins]).refused).toEqual([]);
  expect(setup(start, db).keeper.list()).toEqual(expect.arrayContaining([...manual, pins]));
});

test("names and values it does not know come back unchanged, also after a restart", () => {
  const { db, keeper } = setup();
  const settings = [
    setting("later.version", { b: [1, null, "é"], a: { __proto__x: 1.5 } }),
    setting("theme", "sepia"),
    setting("toString", null),
  ];
  expect(keeper.put(settings)).toEqual({ kept: settings, refused: [] });
  expect(setup(start, db).keeper.list()).toEqual(settings);
});

test("the newest change stays in whatever order they come", () => {
  const older = setting("theme", "light", start - 1, 5, "z");
  const newer = setting("theme", "dark");
  for (const order of [
    [older, newer],
    [newer, older],
  ]) {
    const { keeper } = setup();
    for (const one of order) keeper.put([one]);
    expect(keeper.list()).toEqual([newer]);
  }
});

test("an older change is refused, and the same one again is neither kept nor refused", () => {
  const { keeper } = setup();
  keeper.put([setting("theme", "dark")]);
  expect(keeper.put([setting("theme", "dark")])).toEqual({ kept: [], refused: [] });
  expect(keeper.put([setting("theme", "light", start - 1)]).refused).toEqual([
    { name: "theme", reason: "older" },
  ]);
});

test("what does not fit is refused by itself", () => {
  const { keeper } = setup();
  const { kept, refused } = keeper.put([
    setting("é".repeat(maxSavedSettingNameBytes / 2 + 1), 1),
    setting("theme", "dark"),
    setting("big", "a".repeat(maxSavedSettingValueBytes - 1)),
    setting("ahead", 1, start + day + 1),
    setting("fits", "a".repeat(maxSavedSettingValueBytes - 2)),
  ]);
  expect(kept.map(({ name }) => name)).toEqual(["theme", "fits"]);
  expect(refused.map(({ reason }) => reason)).toEqual(["too_large", "too_large", "ahead"]);
});

test("a full server refuses another setting and still takes a change of one it has", () => {
  const { keeper } = setup();
  keeper.put(Array.from({ length: maxSavedSettings }, (_, index) => setting(`n${index}`, 1)));
  expect(keeper.put([setting("one.more", 1)]).refused).toEqual([
    { name: "one.more", reason: "full" },
  ]);
  expect(keeper.put([setting("n0", 2, start + 1)]).refused).toEqual([]);
  expect(keeper.list()).toHaveLength(maxSavedSettings);
});

test("all settings together stay below their limit", () => {
  const { keeper } = setup();
  const value = "a".repeat(maxSavedSettingValueBytes - 2);
  const settings = Array.from({ length: 70 }, (_, index) => setting(`n${index}`, value));
  const { kept, refused } = keeper.put(settings);
  expect(new Set(refused.map(({ reason }) => reason))).toEqual(new Set(["full"]));
  expect(kept.length * maxSavedSettingValueBytes).toBeLessThanOrEqual(maxSavedSettingsBytes);
  const reply = encodeMessage({ type: "reply", id: 1, result: { settings: keeper.list() } });
  expect(reply.length).toBeLessThan(2 * maxSavedSettingsBytes);
});

test("a change kept while the clock was years ahead stays until another one comes", () => {
  const { keeper, setClock } = setup(start + 3650 * day);
  keeper.put([setting("theme", "light", start + 3650 * day)]);
  expect(keeper.list()).toHaveLength(1);
  setClock(start);
  expect(keeper.list()).toEqual([setting("theme", "light", 0)]);
  expect(keeper.put([setting("theme", "dark")]).refused).toEqual([]);
  expect(keeper.list()).toEqual([setting("theme", "dark")]);
});

test("a value of this server from a clock that was years ahead gives way to an offer", () => {
  const { keeper, setClock } = setup(start + 3650 * day);
  keeper.change(new Map([["list/coral", "old"]]), "server-a");
  setClock(start);
  const offered = setting("list/coral", "new", 0, 5, "server-a");
  expect(keeper.offer("list/coral", "new", offered.stamp)).toEqual([offered]);
  expect(keeper.list()).toEqual([offered]);
});

test("an older client's pin changes leave the shared order intact across restarts", async () => {
  const db = memoryDatabase();
  db.exec(`
    INSERT INTO projects(id, name, path) VALUES ('p', 'Notes', '/notes');
    INSERT INTO sessions(id, project_id, agent, title, state, created, last_activity, seq, pinned_at)
      VALUES ('a', 'p', 'fake', 'Plan', 'idle', 1, 1, 0, 2),
             ('b', 'p', 'fake', 'Draft', 'idle', 1, 1, 0, 3);
  `);
  const server = String(db.prepare("SELECT id FROM server").get()!.id);
  const restart = () => setupConnection({ handlers: setupHandlers({ db }) });
  const first = restart();
  expect(first.sent[0]).toMatchObject({
    features: expect.arrayContaining(["session-pin-order", "saved-settings"]) as unknown,
  });
  first.hello(["saved-settings", "session-pin-order"]);
  const order = setting("sidebar.sessionPinOrder", [server + "/2/a", server + "/3/b"], Date.now());
  first.request(1, "savedSettings.put", { settings: [order] });
  expect(await first.reply(1)).toMatchObject({ result: { refused: [] } });
  const old = restart();
  old.hello(["saved-settings"]);
  for (const pinned of [false, true]) {
    const id = pinned ? 2 : 1;
    old.request(id, "sessions.pin", { session: "a", pinned });
    expect(await old.reply(id)).toMatchObject({ result: {} });
  }
  expect(db.prepare("SELECT pinned_at FROM sessions WHERE id='a'").get()?.pinned_at).not.toBe(2);
  const next = restart();
  next.hello(["saved-settings", "session-pin-order"]);
  next.request(1, "savedSettings.subscribe", {});
  expect(await next.reply(1)).toMatchObject({ result: { settings: [order] } });
});
