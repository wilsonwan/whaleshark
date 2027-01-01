import { z } from "zod";
import { issueFilter, pullFilter, type ForgePullRequestFilter } from "./forge.ts";
import { cloudProviders } from "./dictation.ts";
import { serverIdSchema } from "./directory.ts";
import { maxReadAloudSpeed, minReadAloudSpeed, readAloudServices } from "./read-aloud.ts";

const maxNames = 64;
const maxNameLength = 64;
const maxTextLength = 512;
const maxComputers = 256;

function oneOf<const Value extends string | number | null>(
  values: readonly Value[],
  initial: NoInfer<Value>,
) {
  return {
    kind: "one-of" as const,
    values,
    initial,
    read: (value: unknown) => values.find((known) => known === value),
  };
}

function yesNo(initial: boolean) {
  return {
    kind: "yes-no" as const,
    initial,
    read: (value: unknown) => (typeof value === "boolean" ? value : undefined),
  };
}

function numberFrom(limits: { min: number; max: number; whole: boolean }, initial: number) {
  return {
    kind: "number" as const,
    ...limits,
    initial,
    read: (value: unknown) =>
      typeof value === "number" &&
      value >= limits.min &&
      value <= limits.max &&
      (!limits.whole || Number.isInteger(value))
        ? value
        : undefined,
  };
}

/** Reads as whole numbers, and as the words an earlier version stored for some of them. */
function sizeFrom(
  limits: { min: number; max: number },
  words: Readonly<Record<string, number>>,
  initial: number,
) {
  const number = numberFrom({ ...limits, whole: true }, initial);
  return {
    ...number,
    kind: "size" as const,
    words,
    read: (value: unknown) =>
      typeof value === "string" && Object.hasOwn(words, value) ? words[value] : number.read(value),
  };
}

const pixels = (min: number, initial: number) =>
  numberFrom({ min, max: 100_000, whole: true }, initial);

function text<const Initial extends string | null>(initial: Initial) {
  return textOf("text", initial);
}

/**
 * The computer the person chose, by the id of its server, or by the app's own id of the connection
 * for a server that has none.
 */
function computer<const Initial extends string | null>(initial: Initial) {
  return textOf("computer", initial);
}

function textOf<const Kind extends string, const Initial extends string | null>(
  kind: Kind,
  initial: Initial,
) {
  return {
    kind,
    max: maxTextLength,
    initial,
    read: (value: unknown): string | Initial | undefined => {
      if (value === initial) return initial;
      return typeof value === "string" && value !== "" && value.length <= maxTextLength
        ? value
        : undefined;
    },
  };
}

/** Reads as every name stored, also one this version does not know, and then the names missing. */
function orderOf(
  names: readonly string[],
  count = maxNames,
  length = maxNameLength,
  accepts?: (name: string) => boolean,
) {
  return {
    kind: "order" as const,
    names,
    initial: names,
    read: (value: unknown): readonly string[] | undefined =>
      Array.isArray(value) &&
      value.length <= count &&
      value.every(
        (name) => typeof name === "string" && name.length <= length && (!accepts || accepts(name)),
      )
        ? [...new Set([...(value as string[]), ...names])]
        : undefined,
  };
}

function sessionPinKey(key: string) {
  const first = key.indexOf("/");
  const second = key.indexOf("/", first + 1);
  const time = key.slice(first + 1, second);
  return (
    serverIdSchema.safeParse(key.slice(0, first)).success &&
    second > first + 1 &&
    second < key.length - 1 &&
    /^(0|[1-9][0-9]*)$/.test(time) &&
    Number.isSafeInteger(Number(time))
  );
}

function shortcuts() {
  type Choices = Readonly<Record<string, string | null>>;
  return {
    kind: "shortcuts" as const,
    initial: {} as Choices,
    read: (value: unknown): Choices | undefined => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      const entries = Object.entries(value);
      if (
        entries.length > maxNames ||
        !entries.every(
          ([name, keys]) =>
            name.length <= maxNameLength &&
            (keys === null || (typeof keys === "string" && keys.length <= maxNameLength)),
        )
      )
        return undefined;
      return value as Choices;
    },
  };
}

export interface KeptFilter {
  name: string;
  filter: ForgePullRequestFilter;
}

function keptFilters(filter: typeof issueFilter | typeof pullFilter) {
  const max = 20;
  const schema = z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .min(1)
          .max(maxNameLength)
          .refine((name) => !/\p{Cc}/u.test(name)),
        filter: filter.strict(),
      }),
    )
    .max(max)
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length);
  return {
    kind: "filters" as const,
    max,
    initial: [] as KeptFilter[],
    read: (value: unknown): KeptFilter[] | undefined => schema.safeParse(value).data,
  };
}

const maxSnoozeTimes = 12;
export const maxSnoozeMinutes = 525_600;
export const snoozeDays = [
  "today",
  "tomorrow",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
export type SnoozeDay = (typeof snoozeDays)[number];
/** A length in minutes, or a clock time of a day by the calendar of the device. */
export type SnoozeTime = { after: number } | { day: SnoozeDay; at: string };

export const snoozeTimeSchema = z.union([
  z.strictObject({ after: z.int().min(1).max(maxSnoozeMinutes) }),
  z.strictObject({
    day: z.enum(snoozeDays),
    at: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/),
  }),
]);

function snoozeTimes(initial: readonly SnoozeTime[]) {
  const schema = z.array(snoozeTimeSchema).max(maxSnoozeTimes);
  return {
    kind: "snooze-times" as const,
    max: maxSnoozeTimes,
    initial,
    read: (value: unknown): readonly SnoozeTime[] | undefined => schema.safeParse(value).data,
  };
}

function computers() {
  return {
    kind: "computers" as const,
    max: maxComputers,
    initial: [] as readonly string[],
    read: (value: unknown): readonly string[] | undefined =>
      Array.isArray(value) &&
      value.length <= maxComputers &&
      value.every((id) => serverIdSchema.safeParse(id).success)
        ? (value as string[])
        : undefined,
  };
}

export const summarySections = {
  workspace: ["computer", "folder", "files", "commands"],
  repository: ["branch", "git", "repository", "changes"],
  services: ["servers"],
  automation: ["automations"],
  related: ["origin", "sideChat"],
  agent: ["plan"],
  usage: ["limits", "context"],
  activity: ["resources"],
} as const;

export type SummarySection = keyof typeof summarySections;
export type SummaryRow = (typeof summarySections)[SummarySection][number];

const summaryId = z.string().min(1).max(maxNameLength);
const layoutSchema = z
  .array(
    z.object({
      id: summaryId,
      rows: z.array(z.object({ id: summaryId, shown: z.boolean() })).max(maxNames),
    }),
  )
  .max(maxNames);
export type SummaryLayout = z.output<typeof layoutSchema>;

const hiddenRows = new Set<SummaryRow>(["git", "plan", "limits", "context", "resources"]);
const initialLayout: SummaryLayout = Object.entries(summarySections).map(([id, rows]) => ({
  id,
  rows: rows.map((row) => ({ id: row, shown: !hiddenRows.has(row) })),
}));

function completeOrder<T extends { id: string }>(entries: T[], defaults: T[]) {
  const ordered = entries.filter(
    (item, at) => entries.findIndex((other) => item.id === other.id) === at,
  );
  for (const [index, item] of defaults.entries()) {
    if (ordered.some((other) => other.id === item.id)) continue;
    const previous = defaults[index - 1];
    const next = defaults
      .slice(index + 1)
      .find((after) => ordered.some((other) => other.id === after.id));
    const at = previous
      ? ordered.findIndex((other) => other.id === previous.id) + 1
      : next
        ? ordered.findIndex((other) => other.id === next.id)
        : ordered.length;
    ordered.splice(at, 0, item);
  }
  return ordered;
}

const summaryLayout = {
  kind: "summary-layout" as const,
  initial: initialLayout,
  read: (value: unknown): SummaryLayout | undefined => {
    const result = layoutSchema.safeParse(value);
    if (!result.success) return undefined;
    const sections = completeOrder(result.data, initialLayout).map(({ id, rows }) => ({
      id,
      rows: completeOrder(rows, initialLayout.find((section) => section.id === id)?.rows ?? []),
    }));
    return sections.length <= maxNames &&
      sections.every((section) => section.rows.length <= maxNames)
      ? sections
      : undefined;
  },
};

const onDevice = <Values>(values: Values) => ({
  belongs: "device" as const,
  perComputer: false as const,
  ...values,
});
const everywhere = <Values>(values: Values) => ({
  belongs: "everywhere" as const,
  perComputer: false as const,
  ...values,
});
const everywherePerComputer = <Values>(values: Values) => ({
  belongs: "everywhere" as const,
  perComputer: true as const,
  ...values,
});

const hexColour = z.string().regex(/^#[0-9a-f]{6}$/i);
const themeName = z
  .string()
  .trim()
  .min(1)
  .max(maxNameLength)
  .refine((name) => !/\p{Cc}/u.test(name));
export const colourThemeSchema = z.strictObject({
  name: themeName,
  scheme: z.enum(["light", "dark"]),
  background: hexColour,
  surface: hexColour,
  text: hexColour,
  accent: hexColour,
  border: hexColour,
});
export type ColourTheme = z.infer<typeof colourThemeSchema>;

const alerts = ["sound", "quiet", "quiet-away", "off"] as const;

/**
 * Every setting an app keeps for its person, by name. `belongs` tells one that stays on the device
 * from one that follows the person to every device, and `perComputer` one that has a value for
 * each computer. `read` gives the value when this version knows it, and undefined for any other.
 */
export const savedSettings = {
  /** Whether this device shares its settings that belong everywhere with the person's others. */
  sameEverywhere: onDevice(yesNo(true)),
  "browser.searchEngine": onDevice(
    oneOf(["duckduckgo", "google", "bing", "brave", "kagi", "ecosia", "custom"], "duckduckgo"),
  ),
  "browser.searchUrl": onDevice(text("")),

  /** The computers of the person's list that this device does not show. */
  "computers.hidden": onDevice(computers()),
  "subagents.hidden": onDevice(orderOf([], 16_384, 8192)),

  "theme.light": everywhere(text("Original")),
  "theme.dark": everywhere(text("Original")),
  theme: everywhere(oneOf(["system", "light", "dark"], "system")),
  font: everywhere(oneOf(["geist", "inter", "system"], "geist")),
  codeFont: everywhere(oneOf(["match", "geist-mono", "jetbrains-mono", "system"], "match")),
  /** The zoom of the whole interface, in per cent. */
  interfaceSize: onDevice(
    sizeFrom({ min: 50, max: 200 }, { compact: 92, default: 100, comfortable: 108 }, 100),
  ),
  /** In pixels, before the zoom. */
  messageTextSize: onDevice(
    sizeFrom({ min: 12, max: 22 }, { small: 13, default: 15, large: 16, larger: 18 }, 15),
  ),
  /** In pixels, before the zoom. */
  codeTextSize: onDevice(
    sizeFrom({ min: 10, max: 20 }, { small: 11, default: 13, large: 14, larger: 16 }, 13),
  ),

  /** How long panels take to open and close, in milliseconds. */
  "panels.duration": onDevice(numberFrom({ min: 0, max: 400, whole: true }, 190)),

  "sidebar.folderOrderMode": everywhere(oneOf(["automatic", "manual"], "automatic")),
  "sidebar.sessionPinOrder": everywhere(orderOf([], 1024, 512, sessionPinKey)),
  "sidebar.folderOrder": everywhere(orderOf([], 1024, 512)),
  "sidebar.pinnedFolders": everywhere(orderOf([], 1024, 512)),
  /** The ids of missions. It orders only those that are pinned, which their sessions say. */
  "sidebar.projectOrder": everywhere(orderOf([], 1024)),
  "sidebar.order": everywhere(orderOf(["forge", "bots", "automations"])),
  "sidebar.forge": everywhere(yesNo(true)),
  "sidebar.bots": everywhere(yesNo(true)),
  "sidebar.automations": everywhere(yesNo(true)),
  "sidebar.grouping": everywhere(oneOf(["none", "state", "project", "machine"], "none")),
  "sidebar.sort": everywhere(oneOf(["active", "newest", "name"], "active")),
  /** For how many days a session is quiet before it folds away. */
  "sidebar.foldAfter": everywhere(oneOf([1, 3, 7, "never"], 1)),
  "sidebar.needsYouFirst": everywhere(yesNo(true)),
  "sidebar.width": onDevice(pixels(220, 296)),
  "tools.width": onDevice(pixels(320, 480)),
  "bottom.height": onDevice(pixels(120, 240)),
  /** Whether long lines of changes go on in the next line. */
  "changes.wrap": onDevice(yesNo(true)),
  /** What Ignore whitespace was left at. */
  "changes.ignoreWhitespace": onDevice(yesNo(false)),
  /** The colours of added and removed lines, and of every count of them. */
  "changes.colours": everywhere(oneOf(["red-green", "blue-orange"], "red-green")),
  /** Whether the lines of a file show at once. With `auto`, each page decides. */
  "changes.start": everywhere(oneOf(["auto", "open", "folded"], "auto")),
  "files.markdown": onDevice(yesNo(false)),
  "files.html": onDevice(yesNo(false)),
  "files.csv": onDevice(yesNo(false)),
  "files.tsv": onDevice(yesNo(false)),
  "files.svg": onDevice(yesNo(false)),
  "forge.width": onDevice(pixels(280, 400)),
  "automations.width": onDevice(pixels(280, 400)),

  "reader.mode": onDevice(oneOf(["Minimal", "Balanced", "Full"], "Balanced")),
  "reader.foldReports": onDevice(yesNo(false)),
  "reader.expandReasoning": onDevice(yesNo(false)),
  "reader.fileLinks": onDevice(oneOf(["dialog", "pane"], "dialog")),
  "reader.gitLinks": onDevice(oneOf(["app", "browser"], "app")),
  "composer.returnKey": everywhere(oneOf(["send", "newline"], "send")),
  "composer.showSkillsInSlash": onDevice(yesNo(true)),
  /** Whether the summary of a session shows beside its conversation, where there is room. */
  "session.summary": everywhere(yesNo(true)),
  "session.summaryLayout": onDevice(summaryLayout),

  "forge.pullRequests": everywhere(
    oneOf(["needs-review", "mine", "assigned", "everything"], "everything"),
  ),
  "forge.issueFilters": everywhere(keptFilters(issueFilter)),
  "forge.pullRequestFilters": everywhere(keptFilters(pullFilter)),
  "forge.issues": everywhere(oneOf(["assigned", "mine", "everything"], "everything")),

  /** The figures the Usage page showed last. */
  "usage.figures": everywhere(oneOf(["Cost", "Tokens", "Limits"], "Cost")),

  "ask.archive": everywhere(yesNo(true)),
  "ask.deleteAutomation": everywhere(yesNo(true)),
  "ask.stopAgent": everywhere(yesNo(true)),
  "ask.closeTerminal": everywhere(yesNo(true)),
  /** How Ctrl+Q quits the desktop app: held down, pressed twice, or at the first press. */
  "window.quitKey": onDevice(oneOf(["hold", "twice", "once"], "hold")),

  "sessions.waitForEnd": everywhere(yesNo(false)),
  "sessions.openAtLastMessage": onDevice(yesNo(false)),
  /** What the snooze menus offer, besides a time of one's own. */
  "sessions.snoozeTimes": everywhere(
    snoozeTimes([
      { after: 60 },
      { after: 180 },
      { day: "today", at: "18:00" },
      { day: "tomorrow", at: "09:00" },
      { day: "mon", at: "09:00" },
    ]),
  ),
  "newSession.fetchFirst": everywhere(yesNo(true)),

  /**
   * Whether a model on a computer or a cloud service turns speech into text, or null until one is
   * chosen: `dictation.computer`, `dictation.cloud` and `dictation.provider` then say it, as an
   * earlier version kept it.
   */
  "dictation.with": everywhere(oneOf(["model", "cloud", null], null)),
  /** The cloud service, or null for the first one with a key. */
  "dictation.service": everywhere(oneOf([...cloudProviders, null], null)),
  /**
   * The computer whose model is used and the one that talks to the cloud service. `session` is the
   * computer of each session, and null is the one the app runs on, or else the session's.
   */
  "dictation.modelComputer": everywhere(computer(null)),
  "dictation.cloudComputer": everywhere(computer(null)),
  "dictation.computer": everywhere(computer(null)),
  "dictation.cloud": everywherePerComputer(yesNo(false)),
  "dictation.provider": everywherePerComputer(oneOf([...cloudProviders, null], null)),
  "dictation.sendRecordings": everywhere(yesNo(false)),
  "dictation.enabled": onDevice(yesNo(true)),
  "keyboard.shortcuts": onDevice(shortcuts()),
  "dictation.shortcut": onDevice(oneOf(["auto", "toggle", "hold"], "auto")),
  /** The id the browser engine gives a microphone, or empty for the system's default. */
  "dictation.microphone": onDevice(text("")),

  /** How long a pause ends a message, in milliseconds. */
  "conversation.pause": everywhere(oneOf([600, 900, 1200, 1800], 900)),
  "conversation.read": everywhere(oneOf(["full", "first"], "full")),

  /**
   * What reads aloud, or null until one is chosen: `readAloud.from` then says it, as an earlier
   * version kept it.
   */
  "readAloud.with": everywhere(oneOf(["model", "cloud", "device", null], null)),
  /** The cloud service, or null for the first one with a key. */
  "readAloud.service": everywhere(oneOf([...readAloudServices, null], null)),
  /** As `dictation.modelComputer` and `dictation.cloudComputer`. */
  "readAloud.modelComputer": everywhere(computer(null)),
  "readAloud.cloudComputer": everywhere(computer(null)),
  /** The model and voice chosen for each cloud service, or null for what the service begins with. */
  "readAloud.xaiVoice": everywhere(text(null)),
  "readAloud.groqModel": everywhere(text(null)),
  "readAloud.groqVoice": everywhere(text(null)),
  "readAloud.openrouterModel": everywhere(text(null)),
  "readAloud.openrouterVoice": everywhere(text(null)),
  "readAloud.elevenlabsModel": everywhere(text(null)),
  "readAloud.elevenlabsVoice": everywhere(text(null)),
  "readAloud.customModel": everywhere(text(null)),
  "readAloud.customVoice": everywhere(text(null)),
  /**
   * The computer whose model speaks, `local` for the one the app runs on, or `device` for a voice of
   * the device itself.
   */
  "readAloud.from": everywhere(computer("local")),
  /** A voice of the model, or null for its first. */
  "readAloud.modelVoice": everywhere(text(null)),
  /** The `voiceURI` of a voice of the device, or null for its default. */
  "readAloud.deviceVoice": onDevice(text(null)),
  "readAloud.speed": everywhere(
    numberFrom({ min: minReadAloudSpeed, max: maxReadAloudSpeed, whole: false }, 1),
  ),
  "readAloud.skipCode": everywhere(yesNo(true)),
  /** Whether the videos of proofs are read aloud. */
  "proofs.aloud": onDevice(yesNo(true)),

  /** The computer that collects the notices of the others, by the id of its server. */
  "hub.computer": everywhere(computer(null)),
  /**
   * Whether devices reach the computers through the hub, and the computers left out. A server ends
   * that by these settings, and begins it only with `hub.reach`.
   */
  "hub.reach": everywhere(yesNo(false)),
  "hub.reachOut": everywhere(computers()),

  "notify.on": onDevice(yesNo(true)),
  "notify.approval": onDevice(oneOf(alerts, "sound")),
  "notify.question": onDevice(oneOf(alerts, "sound")),
  "notify.finished": onDevice(oneOf(alerts, "quiet-away")),
  "notify.failed": onDevice(oneOf(alerts, "sound")),
  "notify.automation": onDevice(oneOf(alerts, "sound")),
  "notify.asked": onDevice(yesNo(true)),
  "notify.badge": onDevice(yesNo(true)),

  "shown.gettingStarted": onDevice(yesNo(false)),
  /** The first step of Getting started that is not behind the person. */
  "gettingStarted.step": onDevice(
    oneOf(
      [
        "computer",
        "agents",
        "permissions",
        "look",
        "github",
        "notifications",
        "project",
        "finished",
      ],
      "computer",
    ),
  ),
  /** The version whose release notes were read last, or null before the first start. */
  "shown.notes": onDevice(text(null)),
};

type SavedSettings = typeof savedSettings;
export type SavedSettingName = keyof SavedSettings;
export type SavedSettingValue<Name extends SavedSettingName> = Exclude<
  ReturnType<SavedSettings[Name]["read"]>,
  undefined
>;
export type PerComputerSettingName = {
  [Name in SavedSettingName]: SavedSettings[Name]["perComputer"] extends true ? Name : never;
}[SavedSettingName];
