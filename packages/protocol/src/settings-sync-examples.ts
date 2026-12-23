import type { KeptSetting, NewestSetting, SettingStamp } from "./settings-sync.ts";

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
