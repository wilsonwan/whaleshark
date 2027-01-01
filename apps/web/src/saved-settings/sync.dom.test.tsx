import type { SavedSetting, SettingStamp } from "@whaleshark/protocol";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { ColourThemes, InStepText, ThemeEditorHost } from "../settings";
import { connectedState, fakeServer, result } from "../test/server";
import { restoreRealTimers } from "../test/timers";
import {
  followSettings,
  JoinedNotice,
  readSavedSetting,
  renameComputer,
  useInStep,
  writeSavedSetting,
} from ".";
import { customThemes, presets } from "../theme";
import { quietMs } from "./sync";

const kiln = "kiln";
const now = Date.UTC(2026, 0, 2, 12);
const features = ["saved-settings"];

beforeEach(() => {
  vi.useFakeTimers({ now, shouldAdvanceTime: true });
});
afterEach(() => {
  restoreRealTimers();
});

const stamp = (at: number): SettingStamp => ({ at, count: 0, by: "aaaaaaaaaaaa-bbbbbbbb" });
const setting = (name: string, value: unknown, at = now - 1000): SavedSetting => ({
  name,
  value,
  stamp: stamp(at),
});
const stored = (name: string): unknown =>
  JSON.parse(localStorage.getItem(`whaleshark.setting.${name}`) ?? "null");
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const quiet = () => act(() => vi.advanceTimersByTimeAsync(quietMs));

/** Connects this app to a computer that keeps the settings given. */
async function connect(settings: SavedSetting[], computer = kiln, offered = features) {
  const fake = fakeServer(connectedState(1, "0.0.0", offered));
  const leave = followSettings(computer, fake.server);
  await settle();
  fake.replyTo("savedSettings.subscribe", result({ settings }));
  await settle();
  return { ...fake, leave };
}
type Fake = Awaited<ReturnType<typeof connect>>;

const sent = ({ requests }: Fake) =>
  requests
    .filter(({ method }) => method === "savedSettings.put")
    .map(({ params }) =>
      (params as { settings: SavedSetting[] }).settings.map(({ name, value }) => [name, value]),
    );
const told = () => screen.queryByRole("region", { name: "Your settings" });

test("a folder order from one computer follows the person to another", async () => {
  const pins = ["shared:folder:notes", "project:b"];
  await connect([setting("sidebar.pinnedFolders", pins)]);
  expect(readSavedSetting("sidebar.pinnedFolders")).toEqual(pins);
  const other = await connect([], "studio");
  await quiet();
  expect(sent(other)).toEqual([[["sidebar.pinnedFolders", pins]]]);
});

test("only computers offering session pin order can send or receive it", async () => {
  const name = "sidebar.sessionPinOrder";
  const offered = [...features, "session-pin-order"];
  const server = "a0000000-0000-0000-0000-000000000000";
  const pins = [server + "/1/a", server + "/2/b"];
  const phone = await connect([setting(name, pins)], kiln, offered);
  const old = await connect([setting(name, [], now)], "old");
  expect(readSavedSetting(name)).toEqual(pins);
  for (const [from, update] of [
    [phone, setting(name, pins.toReversed(), now)],
    [old, setting(name, [], now + 1)],
  ] as const)
    from.emit({
      kind: "event",
      connection: 1,
      name: "savedSettings.changed",
      data: { settings: [update] },
    });
  expect(readSavedSetting(name)).toEqual(pins.toReversed());
  const other = await connect([], "other", offered);
  await quiet();
  expect(sent(other)).toEqual([[[name, pins.toReversed()]]]);
  expect(sent(old)).toEqual([]);
});

test("a manual order follows changes from another device while a pins-only server keeps sharing pins", async () => {
  const offered = [...features, "folder-order", "folder-pins"];
  const order = "sidebar.folderOrder";
  const mode = "sidebar.folderOrderMode";
  const pins = "sidebar.pinnedFolders";
  const ids = ["project:b\nshared:folder:notes", "project:a"];
  const desktop = await connect([setting(order, ids), setting(mode, "manual")], kiln, offered);
  const old = await connect([setting(mode, "automatic", now), setting(order, [], now)], "old", [
    ...features,
    "folder-pins",
  ]);
  const phone = await connect([], "phone", offered);
  expect(sent(phone)).toEqual([
    [
      [order, ids],
      [mode, "manual"],
    ],
  ]);
  expect(sent(old)).toEqual([]);
  const change = (server: Fake, update: SavedSetting) =>
    server.emit({
      kind: "event",
      connection: 1,
      name: "savedSettings.changed",
      data: { settings: [update] },
    });
  change(old, setting(order, [], now + 2000));
  change(old, setting(pins, ["project:a"]));
  expect(readSavedSetting(order)).toEqual(ids);
  expect(readSavedSetting(mode)).toBe("manual");
  expect(readSavedSetting(pins)).toEqual(["project:a"]);
  change(phone, setting(order, ids.toReversed(), now));
  expect(readSavedSetting(order)).toEqual(ids.toReversed());
  change(desktop, setting(order, ids, now - 1));
  expect(readSavedSetting(order)).toEqual(ids.toReversed());
  writeSavedSetting(mode, "automatic");
  writeSavedSetting(pins, ["project:b"]);
  await quiet();
  expect(sent(old)).toEqual([[[pins, ["project:b"]]]]);
  expect(sent(desktop).flat()).toContainEqual([order, ids.toReversed()]);
});

test("many steps of one setting go out as one message with the last", async () => {
  const server = await connect([]);
  for (const speed of [1.1, 1.2, 1.3, 1.4]) {
    writeSavedSetting("readAloud.speed", speed);
    await act(() => vi.advanceTimersByTimeAsync(quietMs / 2));
  }
  expect(sent(server)).toEqual([]);
  await quiet();
  expect(sent(server)).toEqual([[["readAloud.speed", 1.4]]]);
});

test("the Return key choice follows the person between computers", async () => {
  const server = await connect([setting("composer.returnKey", "newline")]);
  expect(readSavedSetting("composer.returnKey")).toBe("newline");
  writeSavedSetting("composer.returnKey", "send");
  await quiet();
  expect(sent(server)).toEqual([[["composer.returnKey", "send"]]]);
});

test("nothing is sent while nothing changes", async () => {
  const server = await connect([setting("theme", "dark")]);
  await act(() => vi.advanceTimersByTimeAsync(60 * 60 * 1000));
  expect(server.requests).toEqual([]);
});

test("a setting of the device has no stamp and is neither sent nor taken", async () => {
  const server = await connect([setting("interfaceSize", 120)]);
  expect(readSavedSetting("interfaceSize")).toBe(100);
  writeSavedSetting("interfaceSize", 110);
  await quiet();
  expect(stored("interfaceSize")).toEqual({ value: 110 });
  expect(sent(server)).toEqual([]);
});

test("conversation display stays in this app even when sharing settings", async () => {
  const server = await connect([
    setting("reader.mode", "Minimal"),
    setting("reader.expandReasoning", true),
    setting("reader.fileLinks", "pane"),
  ]);
  expect(readSavedSetting("sameEverywhere")).toBe(true);
  expect(readSavedSetting("reader.mode")).toBe("Balanced");
  expect(readSavedSetting("reader.expandReasoning")).toBe(false);
  expect(readSavedSetting("reader.fileLinks")).toBe("dialog");
  writeSavedSetting("reader.mode", "Full");
  writeSavedSetting("reader.expandReasoning", true);
  writeSavedSetting("reader.fileLinks", "pane");
  writeSavedSetting("theme", "dark");
  await quiet();
  expect(stored("reader.mode")).toEqual({ value: "Full" });
  expect(stored("reader.expandReasoning")).toEqual({ value: true });
  expect(stored("reader.fileLinks")).toEqual({ value: "pane" });
  expect(sent(server)).toEqual([[["theme", "dark"]]]);
});

test("a computer named by an id of this device is not sent until it has one of its own", async () => {
  const server = await connect([]);
  writeSavedSetting("dictation.modelComputer", "0123456789ab");
  writeSavedSetting("dictation.cloud", true, "0123456789ab");
  await quiet();
  expect(sent(server)).toEqual([]);
  renameComputer("0123456789ab", "kiln-server-id");
  await quiet();
  expect(new Map(sent(server).flat() as [string, unknown][])).toEqual(
    new Map<string, unknown>([
      ["dictation.cloud/kiln-server-id", true],
      ["dictation.modelComputer", "kiln-server-id"],
    ]),
  );
});

test("a value kept before there were stamps goes out with the lowest one, and a default not at all", async () => {
  localStorage.setItem("whaleshark.setting.font", '{"value":"inter"}');
  localStorage.setItem("whaleshark.setting.theme", '{"value":"system"}');
  const server = await connect([]);
  expect(sent(server)).toEqual([[["font", "inter"]]]);
  expect(stored("font")).toMatchObject({ stamp: { at: 0, count: 0 } });
});

test("a change on another device shows here at once, and a later one here wins", async () => {
  const server = await connect([]);
  const { result: seen } = renderHook(() => useInStep(kiln));
  act(() =>
    server.emit({
      kind: "event",
      connection: 1,
      name: "savedSettings.changed",
      data: { settings: [setting("theme", "dark", now + 60_000)] },
    }),
  );
  expect(readSavedSetting("theme")).toBe("dark");
  act(() => writeSavedSetting("theme", "light"));
  expect(stored("theme")).toMatchObject({ stamp: { at: now + 60_000, count: 1 } });
  expect(seen.current.state).toBe("exchanging");
  await quiet();
  server.replyTo("savedSettings.put", result({ refused: [] }));
  await settle();
  expect(seen.current).toEqual({ state: "in-step" });
});

test("settings the computer has no room for are counted, and a failed exchange is tried again", async () => {
  const server = await connect([]);
  const { result: seen } = renderHook(() => useInStep(kiln));
  act(() => writeSavedSetting("theme", "dark"));
  await quiet();
  server.replyTo("savedSettings.put", result({ refused: [{ name: "theme", reason: "full" }] }));
  await settle();
  expect(seen.current).toEqual({ state: "refused", settings: 1 });
  act(() => writeSavedSetting("theme", "light"));
  await quiet();
  server.replyTo("savedSettings.put", { outcome: "failure", reason: "timeout" } as never);
  await settle();
  expect(seen.current.state).toBe("failed");
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(server.waiting()).toEqual(["savedSettings.subscribe"]);
});

test("switching off keeps what the device has and sends and takes nothing more, and on again catches up", async () => {
  const server = await connect([setting("theme", "dark")]);
  act(() => writeSavedSetting("sameEverywhere", false));
  expect(readSavedSetting("theme")).toBe("dark");
  act(() => {
    writeSavedSetting("font", "inter");
    server.emit({
      kind: "event",
      connection: 1,
      name: "savedSettings.changed",
      data: { settings: [setting("theme", "light", now + 1000)] },
    });
  });
  await quiet();
  expect(readSavedSetting("theme")).toBe("dark");
  expect(server.requests).toEqual([]);
  act(() => writeSavedSetting("sameEverywhere", true));
  await settle();
  server.replyTo(
    "savedSettings.subscribe",
    result({ settings: [setting("theme", "light", now + 1000)] }),
  );
  await settle();
  expect(readSavedSetting("theme")).toBe("light");
  expect(sent(server)).toEqual([[["font", "inter"]]]);
});

test("a change another window made and sent is not sent again by this one", async () => {
  const server = await connect([]);
  const theirs = setting("theme", "dark", now);
  const { name, ...kept } = theirs;
  act(() => {
    server.emit({
      kind: "event",
      connection: 1,
      name: "savedSettings.changed",
      data: { settings: [theirs] },
    });
    localStorage.setItem(`whaleshark.setting.${name}`, JSON.stringify(kept));
    window.dispatchEvent(new StorageEvent("storage", { key: `whaleshark.setting.${name}` }));
  });
  await quiet();
  expect(readSavedSetting("theme")).toBe("dark");
  expect(sent(server)).toEqual([]);
});

test("joining tells once that own choices changed, and Undo brings them back and stops sharing", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  localStorage.setItem("whaleshark.setting.theme", '{"value":"light"}');
  localStorage.setItem("whaleshark.setting.codeFont", '{"value":"system"}');
  render(<JoinedNotice />);
  const server = await connect([
    setting("theme", "dark"),
    setting("font", "inter"),
    setting("codeFont", "geist-mono"),
  ]);
  expect(told()).not.toBeNull();
  act(() => writeSavedSetting("codeFont", "jetbrains-mono"));
  await quiet();
  const before = sent(server).length;
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(told()).toBeNull();
  expect(readSavedSetting("theme")).toBe("light");
  expect(readSavedSetting("font")).toBe("geist");
  expect(readSavedSetting("codeFont")).toBe("jetbrains-mono");
  expect(readSavedSetting("sameEverywhere")).toBe(false);
  await quiet();
  expect(sent(server)).toHaveLength(before);
});

test("joining says nothing when no own choice changed", async () => {
  localStorage.setItem("whaleshark.setting.font", '{"value":"inter"}');
  render(<JoinedNotice />);
  await connect([setting("theme", "dark"), setting("font", "inter")]);
  expect(readSavedSetting("theme")).toBe("dark");
  expect(told()).toBeNull();
});

test("after Got it, neither the next connection nor another computer tells again", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  localStorage.setItem("whaleshark.setting.theme", '{"value":"light"}');
  render(<JoinedNotice />);
  await connect([setting("theme", "dark")]);
  await user.click(screen.getByRole("button", { name: "Got it" }));
  expect(told()).toBeNull();
  expect(readSavedSetting("theme")).toBe("dark");
  act(() => writeSavedSetting("theme", "light"));
  await connect([setting("theme", "dark", now + 60_000)], "forge");
  expect(readSavedSetting("theme")).toBe("dark");
  expect(told()).toBeNull();
});

test("a connected computer cannot replace shortcuts or receive the ones chosen here", async () => {
  const server = await connect([setting("keyboard.shortcuts", { "session.new": "Alt+J" })]);
  expect(readSavedSetting("keyboard.shortcuts")).toEqual({});
  writeSavedSetting("keyboard.shortcuts", { "session.new": "Ctrl+J" });
  writeSavedSetting("theme", "dark");
  await quiet();
  expect(sent(server)).toEqual([[["theme", "dark"]]]);
});

test("kept filters follow the person from one computer to another", async () => {
  const filters = [
    { name: "Ready", filter: { draft: false, sort: "comments", labels: ["ship"] } },
  ] as const;
  const key = "forge.pullRequestFilters";
  await connect([setting(key, filters)]);
  expect(readSavedSetting(key)).toEqual(filters);
  const second = await connect([], "studio");
  await quiet();
  expect(sent(second).flat()).toContainEqual([key, filters]);
});

test("without hub-devices a refused hub change shows the usual message and is not retried", async () => {
  const server = await connect([]);
  render(<InStepText computer={kiln} />);
  const hub = "11111111-0000-4000-8000-000000000000";
  act(() => writeSavedSetting("hub.computer", hub));
  await quiet();
  expect(sent(server)).toEqual([[["hub.computer", hub]]]);
  server.replyTo(
    "savedSettings.put",
    result({
      refused: [{ name: "hub.computer", reason: "Changing the hub would disconnect this device." }],
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(60 * 60 * 1000));
  expect(screen.getByText("The server there has no room for 1 of your settings")).toBeTruthy();
  expect(sent(server)).toEqual([]);
});

test("a theme change still goes out after correcting the clock while connected", async () => {
  vi.setSystemTime(now + 3 * 86_400_000);
  const server = await connect([]);
  writeSavedSetting("theme", "dark");
  await quiet();
  expect(sent(server)).toEqual([[["theme", "dark"]]]);
  server.replyTo("savedSettings.put", result({ refused: [] }));
  await settle();
  vi.setSystemTime(now);
  writeSavedSetting("theme", "light");
  await quiet();
  expect(sent(server)).toEqual([[["theme", "light"]]]);
});

test("an older peer can change mode without losing the new themes", async () => {
  await connect([
    setting("theme.light", "Paper"),
    setting("theme.dark", "Black"),
    setting("theme", "light"),
  ]);
  const older = await connect([setting("theme", "dark", now)], "studio");
  await quiet();
  expect(readSavedSetting("theme")).toBe("dark");
  expect(readSavedSetting("theme.light")).toBe("Paper");
  expect(readSavedSetting("theme.dark")).toBe("Black");
  expect(sent(older).flat()).toEqual(
    expect.arrayContaining([
      ["theme.light", "Paper"],
      ["theme.dark", "Black"],
    ]),
  );
});

test("only saving sends the selection colour alongside a readable base theme", async () => {
  const server = await connect([]);
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
  fireEvent.change(screen.getByLabelText("Sidebar selection"), { target: { value: "#d0c4ee" } });
  await quiet();
  expect(sent(server)).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save theme" }));
  await quiet();
  const key = "colourTheme/" + readSavedSetting("theme.light");
  const changes = new Map(sent(server).flat() as [string, unknown][]);
  expect(changes.get(key)).toMatchObject({ name: "Original copy" });
  expect(changes.get(key)).not.toHaveProperty("selection");
  expect(changes.get(key + "/selection")).toBe("#d0c4ee");
});

test("offline themes survive a newer preset and deleted themes stay deleted", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  await user.click(screen.getAllByRole("button", { name: "Make your own" })[0]!);
  await user.click(screen.getByRole("button", { name: "Save theme" }));
  const server = await connect([setting("theme.light", "Paper", now + 1000)]);
  await quiet();
  const copy = screen.getByRole("button", { name: "Original copy" });
  expect(screen.getByRole("button", { name: "Paper" }).getAttribute("aria-pressed")).toBe("true");
  const [[name, value]] = sent(server).flat() as [[string, unknown]];
  expect(name).toMatch(/^colourTheme\//);
  expect(value).toMatchObject({ name: "Original copy" });
  server.leave();
  await user.click(copy);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Delete theme" }));
  const stale = await connect([setting(name, value)]);
  await quiet();
  expect(screen.queryByRole("button", { name: "Original copy" })).toBeNull();
  expect(sent(stale).flat()).toContainEqual([name, null]);
});

test("offline choices of a light and a dark theme both survive reconnecting", async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <ThemeEditorHost>
      <ColourThemes />
    </ThemeEditorHost>,
  );
  await user.click(screen.getByRole("button", { name: "Paper" }));
  const other = await connect([setting("theme.dark", "Midnight", now + 1000)]);
  await quiet();
  for (const name of ["Paper", "Midnight"])
    expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
  expect(sent(other)).toEqual([[["theme.light", "Paper"]]]);
});

test("a theme and its code colours travel independently through saved settings", async () => {
  const key = "colourTheme/ocean";
  const syntax = { comment: "#aadfef", italicComments: true, number: "#f2ff57" };
  const theme = { ...presets.dark[0]!, name: "Ocean" };
  await connect([setting(key + "/syntax", syntax)]);
  expect(customThemes().size).toBe(0);
  await connect([setting(key, theme)], "studio");
  expect(customThemes().get("ocean")).toEqual({ ...theme, syntax });
  const other = await connect([], "reader");
  await quiet();
  expect(sent(other).flat()).toEqual(
    expect.arrayContaining([
      [key, theme],
      [key + "/syntax", syntax],
    ]),
  );
});
