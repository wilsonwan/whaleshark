import { describe, expect, test } from "vite-plus/test";
import { savedSettings, type SavedSettingName } from "./saved-settings.ts";

const names = Object.keys(savedSettings) as SavedSettingName[];

test("Git links default to the app on each device", () => {
  const setting = savedSettings["reader.gitLinks"];
  expect([setting.belongs, setting.initial, setting.values]).toEqual([
    "device",
    "app",
    ["app", "browser"],
  ]);
  expect(setting.read("browser")).toBe("browser");
  expect(setting.read("pane")).toBeUndefined();
});

test("every setting allows its own default", () => {
  for (const name of names) {
    const setting = savedSettings[name];
    expect(setting.read(setting.initial), name).toEqual(setting.initial);
  }
});

describe("a value that is not allowed", () => {
  test.each<[SavedSettingName, unknown[]]>([
    ["composer.returnKey", ["unknown", null, true]],
    ["composer.showSkillsInSlash", ["true", 0, null]],
    ["sessions.openAtLastMessage", ["true", 0, null]],
    ["reader.mode", ["Compact", null, 1]],
    ["reader.foldReports", ["true", 1]],
    ["reader.expandReasoning", ["true", 1]],
    ["theme", ["sepia", null, 1]],
    ["ask.archive", ["on", 0]],
    ["changes.colours", ["blue", "Blue-orange", null, true]],
    ["changes.start", ["closed", null, true]],
    ["changes.ignoreWhitespace", ["true", 1, null]],
    ["interfaceSize", [49, 201, 92.5, "huge", "toString", null]],
    ["panels.duration", [-1, 401, 12.5, "190", null]],
    ["tools.width", [319, 500.5, Number.NaN, "500"]],
    ["dictation.computer", ["", 7, "a".repeat(513)]],
    ["dictation.enabled", ["false", 0, null]],
    ["computers.hidden", ["1", ["not an id"], [7]]],
    ["sidebar.folderOrderMode", ["Manual", "active", false, null]],
    ["sidebar.folderOrder", ["a", [null], ["x".repeat(513)], Array.from({ length: 1025 }, String)]],
    ["sidebar.pinnedFolders", [false, [null], ["x".repeat(513)]]],
    ["sidebar.projectOrder", ["a", [7], ["a".repeat(65)], Array.from({ length: 1025 }, String)]],
    ["keyboard.shortcuts", [[], null, "keys", { bad: 5 }, { bad: "a".repeat(65) }]],
    ["sidebar.order", ["forge", [1], Array.from({ length: 65 }, String), ["a".repeat(65)]]],
  ])("of %s is not read", (name, values) => {
    for (const value of values) expect(savedSettings[name].read(value)).toBeUndefined();
  });
});

test("session pin positions follow the person and keep only the first occurrence", () => {
  const order = savedSettings["sidebar.sessionPinOrder"];
  expect([order.belongs, order.initial]).toEqual(["everywhere", []]);
  const a = "ab000000-0000-0000-0000-000000000000/100/a/b";
  const b = a.replace("/100/", "/123/");
  expect(order.read([a, b, a])).toEqual([a, b]);
  const full = Array.from({ length: 1024 }, (_, i) => a + i);
  expect(order.read(full)).toEqual(full);
  expect(order.read([...full, b])).toBeUndefined();
  expect(order.read([a.padEnd(512)])).toEqual([a.padEnd(512)]);
  expect(order.read([a.padEnd(513)])).toBeUndefined();
  for (const invalid of [1, "local/1/s", a.replace("/100/", "/-1/"), a.slice(0, -3)])
    expect(order.read([invalid])).toBeUndefined();
});

test("the folder order and mode follow the person independently of pins", () => {
  const mode = savedSettings["sidebar.folderOrderMode"];
  expect([mode.belongs, mode.initial, mode.read("manual")]).toEqual([
    "everywhere",
    "automatic",
    "manual",
  ]);
  const order = savedSettings["sidebar.folderOrder"];
  expect([order.belongs, order.initial]).toEqual(["everywhere", []]);
  const joined = "project:b\nshared:folder:notes";
  expect(order.read([joined, "project:c", joined])).toEqual([joined, "project:c"]);
  const full = Array.from({ length: 1024 }, (_, i) => "project:" + i);
  expect(order.read(full)).toEqual(full);
  expect(order.read(["x".repeat(512)])).toEqual(["x".repeat(512)]);
});

test("the colours of changes and how files start are the same everywhere, and Ignore whitespace belongs to a device", () => {
  const of = (name: SavedSettingName) => [savedSettings[name].belongs, savedSettings[name].initial];
  expect(of("changes.colours")).toEqual(["everywhere", "red-green"]);
  expect(of("changes.start")).toEqual(["everywhere", "auto"]);
  expect(of("changes.ignoreWhitespace")).toEqual(["device", false]);
  for (const value of ["red-green", "blue-orange"])
    expect(savedSettings["changes.colours"].read(value)).toBe(value);
  for (const value of ["auto", "open", "folded"])
    expect(savedSettings["changes.start"].read(value)).toBe(value);
});

test("Return sends by default across devices and opening at the last message is local and opt-in", () => {
  const key = savedSettings["composer.returnKey"];
  expect([key.belongs, key.initial]).toEqual(["everywhere", "send"]);
  expect(key.values).toEqual(["send", "newline"]);
  for (const value of key.values) expect(key.read(value)).toBe(value);
  const opening = savedSettings["sessions.openAtLastMessage"];
  expect([opening.belongs, opening.initial, opening.read(true)]).toEqual(["device", false, true]);
});

test("skills in slash suggestions start on and stay on this device", () => {
  const { belongs, initial, read } = savedSettings["composer.showSkillsInSlash"];
  expect([belongs, initial, read(false)]).toEqual(["device", true, false]);
});

test("file links open in a dialog by default and the destination belongs to this device", () => {
  const { belongs, initial, values, read } = savedSettings["reader.fileLinks"];
  expect([belongs, initial]).toEqual(["device", "dialog"]);
  expect(values).toEqual(["dialog", "pane"]);
  for (const value of values) expect(read(value)).toBe(value);
  for (const value of ["Dialog", "side", true, null, 1]) {
    expect(read(value)).toBeUndefined();
    expect(read(value) ?? initial).toBe("dialog");
  }
});

test("dictation starts enabled and can be switched off on just this device", () => {
  const { belongs, initial, read } = savedSettings["dictation.enabled"];
  expect(belongs).toBe("device");
  expect(initial).toBe(true);
  expect(read(false)).toBe(false);
});

test("how Ctrl+Q quits belongs to the device, and is to hold it at first", () => {
  const { belongs, initial, values, read } = savedSettings["window.quitKey"];
  expect([belongs, initial]).toEqual(["device", "hold"]);
  expect(values).toEqual(["hold", "twice", "once"]);
  for (const value of values) expect(read(value)).toBe(value);
  for (const value of ["Hold", "never", null, true]) expect(read(value)).toBeUndefined();
});

test("how fast panels move belongs to a device, from not at all to 400 ms", () => {
  const { belongs, initial, read } = savedSettings["panels.duration"];
  expect([belongs, initial]).toEqual(["device", 190]);
  for (const value of [0, 190, 400]) expect(read(value)).toBe(value);
});

test("an order keeps a name this version does not know and gains the ones it misses", () => {
  expect(savedSettings["sidebar.order"].read(["bots", "notes", "bots"])).toEqual([
    "bots",
    "notes",
    "forge",
    "automations",
  ]);
});

test.each([
  ["interfaceSize", { compact: 92, default: 100, comfortable: 108 }],
  ["messageTextSize", { small: 13, default: 15, large: 16, larger: 18 }],
  ["codeTextSize", { small: 11, default: 13, large: 14, larger: 16 }],
] as const)("the words an earlier version stored for %s read as their sizes", (name, sizes) => {
  for (const [word, size] of Object.entries(sizes)) {
    expect(savedSettings[name].read(word)).toBe(size);
    expect(savedSettings[name].read(size)).toBe(size);
  }
  expect(savedSettings[name].initial).toBe(sizes.default);
});

test.each(["forge.issueFilters", "forge.pullRequestFilters"] as const)(
  "%s keeps twenty distinct names with valid filters",
  (key) => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      name: String(i),
      filter: { sort: "comments", labels: ["unknown"] },
    }));
    const { read, belongs } = savedSettings[key];
    expect(belongs).toBe("everywhere");
    expect(read(items)).toEqual(items);
    expect(read([...items, { name: "21", filter: {} }])).toBeUndefined();
    expect(read([items[0], items[0]])).toBeUndefined();
    for (const name of ["", " ", "a".repeat(65)])
      expect(read([{ name, filter: {} }])).toBeUndefined();
    for (const filter of [{ sort: "wrong" }, { branch: "main" }, { labels: [""] }])
      expect(read([{ name: "A", filter }])).toBeUndefined();
    const pulls = [
      { name: "Ready", filter: { draft: false, checks: "passed", review: "approved" } },
    ];
    expect(read(pulls)).toEqual(key === "forge.issueFilters" ? undefined : pulls);
  },
);

describe("the snooze choices", () => {
  const { read, initial, belongs } = savedSettings["sessions.snoozeTimes"];

  test("are the same everywhere, and begin with five", () => {
    expect(belongs).toBe("everywhere");
    expect(initial).toEqual([
      { after: 60 },
      { after: 180 },
      { day: "today", at: "18:00" },
      { day: "tomorrow", at: "09:00" },
      { day: "mon", at: "09:00" },
    ]);
  });

  test("hold up to twelve lengths and times of a day", () => {
    const times = [
      { after: 1 },
      { after: 525_600 },
      { day: "today", at: "00:00" },
      { day: "sun", at: "23:59" },
    ];
    expect(read(times)).toEqual(times);
    expect(read([])).toEqual([]);
    expect(read(Array.from({ length: 12 }, () => ({ after: 5 })))).toHaveLength(12);
    expect(read(Array.from({ length: 13 }, () => ({ after: 5 })))).toBeUndefined();
  });

  test.each([
    { after: 0 },
    { after: 525_601 },
    { after: 1.5 },
    { after: "60" },
    { day: "monday", at: "09:00" },
    { day: "mon", at: "24:00" },
    { day: "mon", at: "9:00" },
    { day: "mon", at: "09:60" },
    { day: "mon" },
    { after: 60, day: "mon", at: "09:00" },
    { after: 60, name: "Soon" },
    null,
  ])("with %j among them are not read", (time) => {
    expect(read([{ after: 60 }, time])).toBeUndefined();
  });
});

describe("the session summary layout", () => {
  const setting = savedSettings["session.summaryLayout"];
  test("one layout on this device starts with eleven of sixteen rows", () => {
    expect([setting.belongs, setting.perComputer]).toEqual(["device", false]);
    const rows = setting.initial.flatMap((s) => s.rows);
    expect(rows).toHaveLength(16);
    expect(rows.filter((r) => !r.shown).map((r) => r.id)).toEqual([
      "git",
      "plan",
      "limits",
      "context",
      "resources",
    ]);
    expect(setting.read([])).toEqual(setting.initial);
    expect(savedSettings["session.summary"].initial).toBe(true);
  });
  test("invalid structures fall back through the store", () => {
    for (const bad of [
      null,
      true,
      "folder",
      {},
      [{}],
      [{ id: "workspace", rows: [{ id: "computer", shown: 1 }] }],
      [{ id: "", rows: [] }],
    ])
      expect(setting.read(bad)).toBeUndefined();
  });
  test("the first occurrence wins, missing defaults return and future entries survive an edit", () => {
    const newer = { id: "more", shown: true };
    const future = { id: "newSection", rows: [newer] };
    const changes = { id: "changes", shown: false };
    const layout = setting.read([
      future,
      {
        id: "repository",
        rows: [changes, newer, { ...changes, shown: true }, { id: "branch", shown: true }],
      },
      { id: "repository", rows: [] },
      future,
    ])!;
    expect(layout.filter((s) => s.id === "newSection")).toEqual([future]);
    expect(layout.filter((s) => s.id === "repository")).toEqual([
      {
        id: "repository",
        rows: [
          changes,
          newer,
          { id: "branch", shown: true },
          { id: "git", shown: false },
          { id: "repository", shown: true },
        ],
      },
    ]);
    expect(layout.find((s) => s.id === "workspace")).toEqual(setting.initial[0]);
    expect(setting.read(layout)).toEqual(layout);
  });
});

test("browser search choices and unfinished templates stay on the device", () => {
  const engine = savedSettings["browser.searchEngine"];
  expect([engine.belongs, engine.initial, engine.read("elsewhere")]).toEqual([
    "device",
    "duckduckgo",
    undefined,
  ]);
  for (const value of ["duckduckgo", "google", "bing", "brave", "kagi", "ecosia", "custom"])
    expect(engine.read(value)).toBe(value);
  const url = savedSettings["browser.searchUrl"];
  expect([url.belongs, url.initial, url.read("unfinished")]).toEqual(["device", "", "unfinished"]);
  expect(url.read("a".repeat(512))).toHaveLength(512);
  expect(url.read("a".repeat(513))).toBeUndefined();
  expect(url.read(42)).toBeUndefined();
});

test("folding reports is a device-only choice that starts off", () => {
  const setting = savedSettings["reader.foldReports"];
  expect([setting.belongs, setting.initial, setting.read(true)]).toEqual(["device", false, true]);
});
