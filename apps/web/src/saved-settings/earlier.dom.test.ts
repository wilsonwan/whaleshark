import type { SavedSettingName } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { moveEarlierSettings } from "./earlier";
import { readSavedSetting, resetSavedSettings, writeSavedSetting } from "./store";

const build = "0a1b2c3d4e5f";

afterEach(() => vi.restoreAllMocks());

function stored(name: string): unknown {
  const text = localStorage.getItem("whaleshark.setting." + name);
  return text === null ? undefined : (JSON.parse(text) as { value: unknown }).value;
}

test.each<[key: string, text: string, settings: Record<string, unknown>]>([
  [
    "whaleshark.appearance",
    '{"mode":"dark","font":"inter","scale":"compact","messageSize":"large","codeSize":"small","codeFont":"jetbrains-mono"}',
    {
      theme: "dark",
      font: "inter",
      interfaceSize: "compact",
      messageTextSize: "large",
      codeTextSize: "small",
      codeFont: "jetbrains-mono",
    },
  ],
  [
    "whaleshark.layout",
    '{"sidebar":true,"tools":true,"bottom":false,"sidebarWidth":360,"toolsWidth":540,"bottomHeight":300,"drawer":null}',
    { "sidebar.width": 360, "tools.width": 540, "bottom.height": 300 },
  ],
  [
    "whaleshark.sidebarEntries",
    '[{"id":"automations","shown":true},{"id":"forge","shown":true},{"id":"bots","shown":false}]',
    {
      "sidebar.order": ["automations", "forge", "bots"],
      "sidebar.automations": true,
      "sidebar.forge": true,
      "sidebar.bots": false,
    },
  ],
  ["whaleshark.sidebarGrouping", "machine", { "sidebar.grouping": "machine" }],
  ["whaleshark.rowIcon", "agent", { "sidebar.icon": "agent" }],
  [
    "whaleshark.detailsHidden",
    '["context","linked"]',
    {
      "details.plan": true,
      "details.context": false,
      "details.where": true,
      "details.started": true,
      "details.linked": false,
    },
  ],
  ["whaleshark.forgeShow.pullRequests", "everything", { "forge.pullRequests": "everything" }],
  ["whaleshark.forgeShow.issues", "mine", { "forge.issues": "mine" }],
  ["whaleshark.confirm.archive", "off", { "ask.archive": false }],
  ["whaleshark.confirm.deleteAutomation", "off", { "ask.deleteAutomation": false }],
  ["whaleshark.confirm.stopAgent", "off", { "ask.stopAgent": false }],
  ["whaleshark.confirm.closeTerminal", "off", { "ask.closeTerminal": false }],
  ["whaleshark.fetchBeforeWorktree", "false", { "newSession.fetchFirst": false }],
  [
    "whaleshark.speech",
    `{"machine":"${build}","uses":{"local":{"cloud":false},"${build}":{"cloud":true,"provider":"groq"}}}`,
    {
      "dictation.computer": build,
      "dictation.cloud/local": false,
      [`dictation.cloud/${build}`]: true,
      [`dictation.provider/${build}`]: "groq",
    },
  ],
  ["whaleshark.sendRecordings", "on", { "dictation.sendRecordings": true }],
  ["whaleshark.dictation.shortcutMode", "hold", { "dictation.shortcut": "hold" }],
  ["whaleshark.dictation.microphone", "6f9e0d", { "dictation.microphone": "6f9e0d" }],
  [
    "whaleshark.conversation",
    '{"pauseMs":1800,"read":"first"}',
    { "conversation.pause": 1800, "conversation.read": "first" },
  ],
  [
    "whaleshark.readAloud",
    '{"from":"device","modelVoice":"am_michael","deviceVoice":"urn:voice:en","speed":1.5,"skipCode":false}',
    {
      "readAloud.from": "device",
      "readAloud.modelVoice": "am_michael",
      "readAloud.deviceVoice": "urn:voice:en",
      "readAloud.speed": 1.5,
      "readAloud.skipCode": false,
    },
  ],
  [
    "whaleshark.notifications",
    '{"version":1,"approval":"quiet","question":"off","finished":"sound","failed":"quiet-away","automation":"off","badge":false}',
    {
      "notify.approval": "quiet",
      "notify.question": "off",
      "notify.finished": "sound",
      "notify.failed": "quiet-away",
      "notify.automation": "off",
      "notify.badge": false,
    },
  ],
  ["whaleshark.gettingStarted", "done", { "shown.gettingStarted": true }],
  ["whaleshark.notes-read", "0.4.1", { "shown.notes": "0.4.1" }],
])("%s moves over and stays for an earlier version", (key, text, settings) => {
  localStorage.setItem(key, text);
  moveEarlierSettings();
  for (const [name, value] of Object.entries(settings)) {
    expect([name, stored(name)]).toEqual([name, value]);
    const [setting, computer] = name.split("/");
    const read = readSavedSetting as (name: SavedSettingName, computer?: string) => unknown;
    expect(read(setting as SavedSettingName, computer)).toEqual(value);
  }
  expect(
    Object.keys(localStorage).filter((key) => key.startsWith("whaleshark.setting.")),
  ).toHaveLength(Object.keys(settings).length);
  expect(localStorage.getItem(key)).toBe(text);
});

test("a later start moves nothing again, so a newer choice stays", () => {
  localStorage.setItem("whaleshark.rowIcon", "agent");
  moveEarlierSettings();
  writeSavedSetting("sidebar.icon", "project");
  moveEarlierSettings();
  expect(readSavedSetting("sidebar.icon")).toBe("project");
});

test("a choice changed in an earlier version since moves over, and the others stay", () => {
  localStorage.setItem("whaleshark.appearance", '{"mode":"dark","font":"inter"}');
  moveEarlierSettings();
  writeSavedSetting("font", "system");
  localStorage.setItem("whaleshark.appearance", '{"mode":"light","font":"inter"}');
  moveEarlierSettings();
  expect(readSavedSetting("theme")).toBe("light");
  expect(readSavedSetting("font")).toBe("system");
});

test("without the note of what moved, a choice that is stored already stays", () => {
  writeSavedSetting("theme", "light");
  localStorage.setItem("whaleshark.appearance", '{"mode":"dark","font":"inter"}');
  localStorage.setItem("whaleshark.settings-moved", "{");
  moveEarlierSettings();
  expect(readSavedSetting("theme")).toBe("light");
  expect(readSavedSetting("font")).toBe("inter");
});

test("one broken value does not keep the others from moving, and a value of a newer version is kept", () => {
  localStorage.setItem("whaleshark.speech", "{");
  localStorage.setItem("whaleshark.notifications", '{"version":2,"badge":false}');
  localStorage.setItem("whaleshark.appearance", '{"mode":"sepia","font":"inter"}');
  moveEarlierSettings();
  expect(readSavedSetting("font")).toBe("inter");
  expect(readSavedSetting("theme")).toBe("system");
  expect(stored("theme")).toBe("sepia");
  expect(readSavedSetting("notify.badge")).toBe(true);
});

test("a choice that storage cannot take holds for the window and moves at the next start", () => {
  localStorage.setItem("whaleshark.rowIcon", "agent");
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  moveEarlierSettings();
  expect(readSavedSetting("sidebar.icon")).toBe("agent");
  write.mockRestore();
  resetSavedSettings();
  moveEarlierSettings();
  expect(stored("sidebar.icon")).toBe("agent");
});
