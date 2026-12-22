import type { SavedSettingName } from "@whaleshark/protocol";
import { isSettingStored, keepEarlierSetting, type EarlierSetting } from "./store";

type Fields = Record<string, unknown>;

const movedKey = "whaleshark.settings-moved";

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function fieldsOf(text: string): Fields {
  const value = parse(text);
  return isFields(value) ? value : {};
}

const named = (names: Readonly<Record<string, SavedSettingName>>) => (text: string) => {
  const fields = fieldsOf(text);
  return Object.entries(names)
    .filter(([field]) => fields[field] !== undefined)
    .map(([field, name]): EarlierSetting => ({ name, value: fields[field] }));
};

const asText =
  (name: SavedSettingName) =>
  (value: string): EarlierSetting[] => [{ name, value }];

const asYesNo =
  (name: SavedSettingName, isYes: (text: string) => boolean) =>
  (value: string): EarlierSetting[] => [{ name, value: isYes(value) }];

const notOff = (text: string) => text !== "off";

const notifications = named({
  approval: "notify.approval",
  question: "notify.question",
  finished: "notify.finished",
  failed: "notify.failed",
  automation: "notify.automation",
  badge: "notify.badge",
});

const sidebarEntries = ["forge", "bots", "automations"] as const;
const detailBlocks = ["plan", "context", "where", "started", "linked"] as const;

function sidebar(text: string): EarlierSetting[] {
  const stored = parse(text);
  if (!Array.isArray(stored)) return [];
  const entries = stored
    .filter(isFields)
    .filter((entry): entry is Fields & { id: string } => typeof entry.id === "string");
  return [
    { name: "sidebar.order", value: entries.map(({ id }) => id) },
    ...sidebarEntries.flatMap((id): EarlierSetting[] => {
      const entry = entries.find((known) => known.id === id);
      return entry ? [{ name: `sidebar.${id}`, value: entry.shown !== false }] : [];
    }),
  ];
}

function details(text: string): EarlierSetting[] {
  const hidden = parse(text);
  if (!Array.isArray(hidden)) return [];
  return detailBlocks.map((block) => ({
    name: `details.${block}`,
    value: !hidden.includes(block),
  }));
}

function speech(text: string): EarlierSetting[] {
  const { machine, uses } = fieldsOf(text);
  return [
    ...(machine === undefined ? [] : [{ name: "dictation.computer" as const, value: machine }]),
    ...Object.entries(isFields(uses) ? uses : {}).flatMap(([computer, use]): EarlierSetting[] =>
      isFields(use)
        ? [
            { name: "dictation.cloud", computer, value: use.cloud === true },
            ...(use.provider === undefined
              ? []
              : [{ name: "dictation.provider" as const, computer, value: use.provider }]),
          ]
        : [],
    ),
  ];
}

/** What each key of an earlier version holds. */
const earlierKeys: Readonly<Record<string, (text: string) => EarlierSetting[]>> = {
  "whaleshark.appearance": named({
    mode: "theme",
    font: "font",
    scale: "interfaceSize",
    messageSize: "messageTextSize",
    codeSize: "codeTextSize",
    codeFont: "codeFont",
  }),
  "whaleshark.layout": named({
    sidebarWidth: "sidebar.width",
    toolsWidth: "tools.width",
    bottomHeight: "bottom.height",
  }),
  "whaleshark.sidebarEntries": sidebar,
  "whaleshark.sidebarGrouping": asText("sidebar.grouping"),
  "whaleshark.rowIcon": asText("sidebar.icon"),
  "whaleshark.detailsHidden": details,
  "whaleshark.forgeShow.pullRequests": asText("forge.pullRequests"),
  "whaleshark.forgeShow.issues": asText("forge.issues"),
  "whaleshark.confirm.archive": asYesNo("ask.archive", notOff),
  "whaleshark.confirm.deleteAutomation": asYesNo("ask.deleteAutomation", notOff),
  "whaleshark.confirm.stopAgent": asYesNo("ask.stopAgent", notOff),
  "whaleshark.confirm.closeTerminal": asYesNo("ask.closeTerminal", notOff),
  "whaleshark.fetchBeforeWorktree": asYesNo("newSession.fetchFirst", (text) => text !== "false"),
  "whaleshark.speech": speech,
  "whaleshark.sendRecordings": asYesNo("dictation.sendRecordings", (text) => text === "on"),
  "whaleshark.dictation.shortcutMode": asText("dictation.shortcut"),
  "whaleshark.dictation.microphone": asText("dictation.microphone"),
  "whaleshark.conversation": named({ pauseMs: "conversation.pause", read: "conversation.read" }),
  "whaleshark.readAloud": named({
    from: "readAloud.from",
    modelVoice: "readAloud.modelVoice",
    deviceVoice: "readAloud.deviceVoice",
    speed: "readAloud.speed",
    skipCode: "readAloud.skipCode",
  }),
  "whaleshark.notifications": (text) => (fieldsOf(text).version === 1 ? notifications(text) : []),
  "whaleshark.gettingStarted": asYesNo("shown.gettingStarted", (text) => text === "done"),
  "whaleshark.notes-read": asText("shown.notes"),
};

const nameOf = ({ name, computer }: EarlierSetting) =>
  computer === undefined ? name : `${name}/${computer}`;

/**
 * Moves over what an earlier version stored. Call it once, before anything reads a setting. The
 * earlier keys stay as they are, and what was moved from them is noted: a setting that no longer
 * matches its note was changed in an earlier version since, and moves over again.
 */
export function moveEarlierSettings() {
  try {
    const noted = localStorage.getItem(movedKey);
    const before = noted === null ? undefined : parse(noted);
    const moved: Fields = isFields(before) ? { ...before } : {};
    const found = Object.entries(earlierKeys)
      .flatMap(([key, read]) => {
        const text = localStorage.getItem(key);
        return text === null ? [] : read(text);
      })
      .filter(
        (setting) => JSON.stringify(moved[nameOf(setting)]) !== JSON.stringify(setting.value),
      );
    for (const setting of found) {
      moved[nameOf(setting)] = setting.value;
      if (isFields(before) || !isSettingStored(setting)) keepEarlierSetting(setting);
    }
    if (found.length) localStorage.setItem(movedKey, JSON.stringify(moved));
  } catch {
    return;
  }
}
