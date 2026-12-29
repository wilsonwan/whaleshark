import type { FollowedSetting } from "./server-settings.ts";
import type { KeptSetting, NewestSetting, SavedSetting, SettingStamp } from "./settings-sync.ts";

const now = 1_790_000_000_000;
const day = 24 * 60 * 60 * 1000;
const stamp = (at: number, count = 0, by = "a"): SettingStamp => ({ at, count, by });
const kept = (value: unknown, at?: SettingStamp): KeptSetting => ({
  value,
  ...(at && { stamp: at }),
});

/** Which copy of a setting every app picks, whatever it is written in. */
export const newestSettingExamples: readonly {
  says: string;
  now: number;
  mine?: KeptSetting;
  theirs?: KeptSetting;
  newest: NewestSetting;
}[] = [
  { says: "nobody has it", now, newest: "neither" },
  {
    says: "only the other has it",
    now,
    theirs: kept("dark", stamp(now)),
    newest: "theirs",
  },
  { says: "only this one has it", now, mine: kept("dark", stamp(now)), newest: "mine" },
  {
    says: "the later time wins",
    now,
    mine: kept("dark", stamp(now - 1, 9, "z")),
    theirs: kept("light", stamp(now)),
    newest: "theirs",
  },
  {
    says: "the higher count wins at one time",
    now,
    mine: kept("dark", stamp(now, 2)),
    theirs: kept("light", stamp(now, 1, "z")),
    newest: "mine",
  },
  {
    says: "the later device in the alphabet wins at one time and count",
    now,
    mine: kept("dark", stamp(now, 1, "4f-1")),
    theirs: kept("light", stamp(now, 1, "4f-2")),
    newest: "theirs",
  },
  {
    says: "the same change is there twice",
    now,
    mine: kept("dark", stamp(now)),
    theirs: kept("dark", stamp(now)),
    newest: "neither",
  },
  {
    says: "a value without a stamp loses to the lowest",
    now,
    mine: kept("dark"),
    theirs: kept("light", stamp(0)),
    newest: "theirs",
  },
  {
    says: "a value without a stamp is sent when the other has none",
    now,
    mine: kept("dark"),
    newest: "mine",
  },
  {
    says: "a stamp a day ahead still counts",
    now,
    mine: kept("dark", stamp(now)),
    theirs: kept("light", stamp(now + day)),
    newest: "theirs",
  },
  {
    says: "a stamp more than a day ahead counts as none",
    now,
    mine: kept("dark", stamp(now - 300 * day)),
    theirs: kept("light", stamp(now + day + 1)),
    newest: "mine",
  },
  {
    says: "a stamp of this device from a clock that was years ahead counts as none",
    now,
    mine: kept("dark", stamp(now + 3650 * day)),
    theirs: kept("light", stamp(now - 300 * day)),
    newest: "theirs",
  },
  {
    says: "a clock that is years behind takes nothing from the others",
    now: now - 3650 * day,
    mine: kept("dark"),
    theirs: kept("light", stamp(now)),
    newest: "mine",
  },
];

/** The stamp of a change to a setting that has the stamp `before`, made at `now` by `b`. */
export const nextStampExamples: readonly {
  says: string;
  now: number;
  before?: SettingStamp;
  next: SettingStamp;
}[] = [
  { says: "a first change", now, next: stamp(now, 0, "b") },
  { says: "a later change", now, before: stamp(now - 1, 7), next: stamp(now, 0, "b") },
  { says: "a second change at one time", now, before: stamp(now), next: stamp(now, 1, "b") },
  {
    says: "a change after one from a clock that is ahead",
    now,
    before: stamp(now + 5000, 3),
    next: stamp(now + 5000, 4, "b"),
  },
  {
    says: "a change after one from a clock that is years ahead",
    now,
    before: stamp(now + 3650 * day),
    next: stamp(now, 0, "b"),
  },
  {
    says: "a change after the highest count",
    now,
    before: stamp(now, Number.MAX_SAFE_INTEGER),
    next: stamp(now + 1, 0, "b"),
  },
];

const server = "11111111-1111-4111-8111-111111111111";

export const forEveryDeviceExamples: readonly {
  name: string;
  value: unknown;
  everywhere: boolean;
}[] = [
  { name: "theme", value: "dark", everywhere: true },
  { name: "theme", value: "a value of a later version", everywhere: true },
  { name: "later.version", value: { any: ["thing"] }, everywhere: true },
  { name: "messageTextSize", value: 16, everywhere: false },
  { name: "reader.mode", value: "Full", everywhere: false },
  { name: "keyboard.shortcuts", value: { "session.new": "Ctrl+J" }, everywhere: false },
  { name: "reader.expandReasoning", value: true, everywhere: false },
  { name: "notify.finished", value: "off", everywhere: false },
  { name: "dictation.modelComputer", value: server, everywhere: true },
  { name: "dictation.modelComputer", value: "session", everywhere: true },
  { name: "dictation.modelComputer", value: null, everywhere: true },
  { name: "dictation.modelComputer", value: "local", everywhere: false },
  { name: "dictation.modelComputer", value: "0123456789ab", everywhere: false },
  { name: "readAloud.from", value: "device", everywhere: true },
  { name: `dictation.cloud/${server}`, value: true, everywhere: true },
  { name: "dictation.cloud/0123456789ab", value: true, everywhere: false },
  { name: "dictation.cloud/local", value: true, everywhere: false },
  { name: "dictation.cloud", value: true, everywhere: false },
  { name: "theme/local", value: "dark", everywhere: false },
];

const price = { agent: null, model: "Large", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };

/** The value that the parts of a setting make on a computer that has `now`. */
export const settingOfPartsExamples: readonly {
  setting: FollowedSetting;
  parts: Readonly<Record<string, unknown>>;
  /** What the server has before, or none. */
  now?: Readonly<Record<string, object>>;
  value: unknown;
}[] = [
  { setting: "branchPrefix", parts: { "": "feat/" }, value: "feat/" },
  { setting: "newSessionAgent", parts: { "": null }, value: null },
  {
    setting: "priceOverrides",
    parts: { "fake/b": { ...price, agent: "fake", model: "b" }, "/large": price },
    value: [price, { ...price, agent: "fake", model: "b" }],
  },
  { setting: "onlyModels", parts: { fake: ["b", "a"] }, value: { fake: ["b", "a"] } },
  {
    setting: "agentDetails",
    parts: {
      codex: { name: "Second", colour: "#3a6fe0", later: 1 },
      fake: { name: "First" },
      bad: { colour: "blue" },
      none: { removed: true },
      "fake/x": { name: "Other" },
    },
    now: { fake: { colour: "#d14343", removed: true }, other: { name: "Gone" } },
    value: {
      fake: { name: "First", removed: true },
      codex: { name: "Second", colour: "#3a6fe0" },
    },
  },
  {
    setting: "agentPreferences",
    parts: { fake: { hidden: ["b"] }, "fake/a/new": { name: "New" }, "other/x": {} },
    now: {
      fake: { off: true, hidden: ["a"], order: ["a"], startWith: "a", env: [] },
      third: { hidden: ["c"] },
    },
    value: {
      fake: {
        off: true,
        startWith: "a",
        env: [],
        hidden: ["b"],
        added: [{ id: "a/new", name: "New" }],
      },
      other: { added: [{ id: "x" }] },
    },
  },
];

const by = (server: string) => `server-00000000-0000-4000-8000-00000000000${server}-00000000`;
const made = (server: string, name: string, value: unknown, at = 0): SavedSetting => ({
  name: `server.${name}`,
  value,
  stamp: stamp(at, 0, by(server)),
});
const word = "words/0123456789abcdef0123456789abcdef";
const whale = (heardAs: string[]) => ({ term: "Whaleshark", heardAs, updated: 1 });

/**
 * What an app ends with that knew no computer and then connects to some for the first time, one
 * after the other, and which settings it says differed on each.
 */
export const meetingExamples: readonly {
  says: string;
  now: number;
  computers: readonly { computer: string; settings: readonly SavedSetting[] }[];
  /** The stamp's `at` and `count`, or only the value where the app made a change of its own. */
  ends: Readonly<Record<string, { value: unknown; at?: number; count?: number }>>;
  differed: Readonly<Record<string, readonly FollowedSetting[]>>;
}[] = [
  {
    says: "the computer met first wins where nobody knows when a value was chosen",
    now,
    computers: [
      { computer: "kiln", settings: [made("a", "branchPrefix", "kiln/")] },
      { computer: "forge", settings: [made("f", "branchPrefix", "forge/")] },
    ],
    ends: { "server.branchPrefix": { value: "kiln/", at: 0, count: 1 } },
    differed: { forge: ["branchPrefix"] },
  },
  {
    says: "the one changed last wins where that is known",
    now,
    computers: [
      {
        computer: "kiln",
        settings: [
          made("a", "branchPrefix", "kiln/", now - 2000),
          made("a", "worktreeIdleDays", 7, now - 2000),
        ],
      },
      {
        computer: "forge",
        settings: [
          made("f", "branchPrefix", "forge/", now - 1000),
          made("f", "worktreeIdleDays", 30, now - 3000),
        ],
      },
    ],
    ends: {
      "server.branchPrefix": { value: "forge/", at: now - 1000, count: 0 },
      "server.worktreeIdleDays": { value: 7, at: now - 2000, count: 0 },
    },
    differed: { forge: ["branchPrefix", "worktreeIdleDays"] },
  },
  {
    says: "lists join, and a word has the spellings of both",
    now,
    computers: [
      {
        computer: "kiln",
        settings: [
          made("a", word, whale(["whale shark"])),
          made("a", "favorites/fake/a", { name: "A" }),
        ],
      },
      {
        computer: "forge",
        settings: [
          made("f", word, whale(["Whale Shark", "wale"])),
          made("f", "favorites/fake/b", { name: "B" }),
        ],
      },
    ],
    ends: {
      [`server.${word}`]: { value: whale(["whale shark", "wale"]) },
      "server.favorites/fake/a": { value: { name: "A" }, at: 0, count: 1 },
      "server.favorites/fake/b": { value: { name: "B" }, at: 0, count: 1 },
    },
    differed: {},
  },
  {
    says: "names and colours of agents join without a question",
    now,
    computers: [
      {
        computer: "kiln",
        settings: [
          made("a", "agentDetails/fake", { name: "Night shift" }, now - 2000),
          made("a", "agentDetails/codex", { colour: "#2e9457" }, now - 2000),
        ],
      },
      {
        computer: "forge",
        settings: [made("f", "agentDetails/fake", { name: "Day shift" }, now - 1000)],
      },
    ],
    ends: {
      "server.agentDetails/fake": { value: { name: "Day shift" }, at: now - 1000, count: 0 },
      "server.agentDetails/codex": { value: { colour: "#2e9457" }, at: now - 2000, count: 0 },
    },
    differed: {},
  },
  {
    says: "a removed word does not come back",
    now,
    computers: [
      { computer: "kiln", settings: [made("a", word, null, now - 1000)] },
      { computer: "forge", settings: [made("f", word, whale(["wale"]))] },
    ],
    ends: { [`server.${word}`]: { value: null, at: now - 1000, count: 0 } },
    differed: {},
  },
  {
    says: "values that two devices met first on different computers differ too",
    now,
    computers: [
      { computer: "kiln", settings: [made("a", "branchPrefix", "kiln/")] },
      {
        computer: "forge",
        settings: [
          { ...made("f", "branchPrefix", "forge/"), stamp: stamp(0, 1, "zz-other") },
          made("f", "worktreeSweep", true, now - 1000),
        ],
      },
    ],
    ends: {
      "server.branchPrefix": { value: "forge/", at: 0, count: 1 },
      "server.worktreeSweep": { value: true, at: now - 1000, count: 0 },
    },
    differed: { forge: ["branchPrefix"] },
  },
  {
    says: "a computer that met the others before only brings changes",
    now,
    computers: [
      { computer: "kiln", settings: [made("a", "branchPrefix", "kiln/", now - 2000)] },
      {
        computer: "forge",
        settings: [
          made("f", "branchPrefix", "forge/", now - 1000),
          made("a", "worktreeIdleDays", 7, now - 3000),
        ],
      },
    ],
    ends: {
      "server.branchPrefix": { value: "forge/", at: now - 1000, count: 0 },
      "server.worktreeIdleDays": { value: 7, at: now - 3000, count: 0 },
    },
    differed: {},
  },
  {
    says: "a setting unknown here is kept as it came",
    now,
    computers: [
      {
        computer: "kiln",
        settings: [{ name: "later.version", value: { any: [1, null] }, stamp: stamp(now - 5) }],
      },
    ],
    ends: { "later.version": { value: { any: [1, null] }, at: now - 5, count: 0 } },
    differed: {},
  },
];
