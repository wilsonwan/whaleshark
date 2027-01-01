import { act, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createKept } from "./kept";
import { openSettings, renderApp } from "../test/app";
import {
  readSavedSetting,
  readBindings,
  writeBindings,
  useBindings,
  resetSavedSettings,
  useSavedSetting,
  watchSavedSettings,
  writeSavedSetting,
} from "./store";

const key = (name: string) => "whaleshark.setting." + name;

afterEach(() => vi.restoreAllMocks());

test("a missing, broken or unknown value reads as the default, one setting at a time", () => {
  writeSavedSetting("font", "inter");
  expect(readSavedSetting("theme")).toBe("system");
  for (const text of ["{", "null", "[]", '"dark"', "{}", '{"value":"sepia"}', '{"value":3}']) {
    localStorage.setItem(key("theme"), text);
    expect([text, readSavedSetting("theme")]).toEqual([text, "system"]);
  }
  expect(readSavedSetting("font")).toBe("inter");
});

test("a value of a newer version is still stored after another setting is saved", () => {
  const newer = '{"value":"sepia","at":1}';
  localStorage.setItem(key("theme"), newer);
  writeSavedSetting("font", "inter");
  writeSavedSetting("theme", "sepia" as never);
  expect(localStorage.getItem(key("theme"))).toBe(newer);
});

test("a component follows its setting, and only the settings watched are announced", () => {
  const { result } = renderHook(() => useSavedSetting("sidebar.grouping"));
  const other = vi.fn();
  const stop = watchSavedSettings(["theme"], other);
  act(() => result.current[1]("machine"));
  expect(result.current[0]).toBe("machine");
  expect(other).not.toHaveBeenCalled();
  stop();
});

test("a change made in another window shows at once, and so does cleared storage", () => {
  const { result } = renderHook(() => useSavedSetting("ask.archive"));
  localStorage.setItem(key("ask.archive"), '{"value":false}');
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: key("ask.archive") }));
  });
  expect(result.current[0]).toBe(false);
  localStorage.clear();
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
  });
  expect(result.current[0]).toBe(true);
});

test("each computer has its own value, and a change for one is announced", () => {
  const { result } = renderHook(() => useSavedSetting("dictation.cloud", "a/b"));
  writeSavedSetting("dictation.cloud", true, "other");
  expect(result.current[0]).toBe(false);
  localStorage.setItem(key("dictation.cloud/a/b"), '{"value":true}');
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: key("dictation.cloud/a/b") }));
  });
  expect(result.current[0]).toBe(true);
});

test.each(["setItem", "both"])(
  "a change holds while the window is open when storage refuses %s",
  (refused) => {
    const refuse = () => {
      throw new Error("blocked");
    };
    writeSavedSetting("readAloud.speed", 1.25);
    const { unmount } = renderApp();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    if (refused === "both") vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    act(() => writeSavedSetting("readAloud.speed", 2));
    expect(readSavedSetting("readAloud.speed")).toBe(2);
    expect(screen.getByRole("alert").textContent).toContain("until you close this window");
    unmount();
    resetSavedSettings();
    expect(readSavedSetting("readAloud.speed")).toBe(refused === "both" ? 1 : 1.25);
  },
);

test("the warning stays until every change is saved and the latest choices survive reopening", () => {
  const { unmount } = renderApp();
  act(() => openSettings("general"));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const save = localStorage.setItem.bind(localStorage);
  let full = true;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation((name, value) => {
    if (full || name === key("messageTextSize")) throw new Error("full");
    save(name, value);
  });
  act(() => {
    writeSavedSetting("messageTextSize", 16);
    writeSavedSetting("messageTextSize", 17);
    writeSavedSetting("keyboard.shortcuts", { "session.new": null });
  });
  expect(screen.getByRole("alert").textContent).toContain("until you close this window");
  full = false;
  act(() => void window.dispatchEvent(new Event("pagehide")));
  expect(localStorage.getItem("whaleshark.keyboard.shortcuts")).toBeTruthy();
  expect(screen.getByRole("alert")).toBeTruthy();
  vi.restoreAllMocks();
  act(() => void vi.advanceTimersByTime(5000));
  expect(screen.queryByRole("alert")).toBeNull();
  unmount();
  resetSavedSettings();
  expect(readSavedSetting("messageTextSize")).toBe(17);
  expect(readSavedSetting("keyboard.shortcuts")).toEqual({ "session.new": null });
});

test.each([
  { first: "older", notified: true },
  { first: "newer", notified: true },
  { first: "newer", notified: false },
])(
  "two windows keep the latest reading speed when $first retries first, notified=$notified",
  ({ first, notified }) => {
    const name = "readAloud.speed";
    const older = createKept(
      () => localStorage,
      () => 100,
    );
    const newer = createKept(
      () => localStorage,
      () => 200,
    );
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    older.change(name, 1.25);
    newer.change(name, 2);
    setItem.mockRestore();
    const early = first === "older" ? older : newer;
    const late = first === "older" ? newer : older;
    early.retryUnsaved();
    if (notified) {
      late.changedElsewhere(key(name));
      expect(late.hasUnsaved()).toBe(late === newer);
      expect(late.get(name)?.value).toBe(2);
    }
    late.retryUnsaved();
    expect(late.hasUnsaved()).toBe(false);
    expect(createKept(() => localStorage).get(name)?.value).toBe(2);
  },
);

test("a computer renamed while storage is full keeps its new name", () => {
  const name = "dictation.computer";
  const kept = createKept(
    () => localStorage,
    () => 100,
  );
  kept.stamp(name, "connection");
  const { stamp } = kept.get(name)!;
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  kept.write(name, "server", stamp);
  setItem.mockRestore();
  kept.changedElsewhere(key(name));
  expect(kept.hasUnsaved()).toBe(true);
  kept.retryUnsaved();
  expect(kept.hasUnsaved()).toBe(false);
  expect(createKept(() => localStorage).get(name)?.value).toBe("server");
});

test("the folder sequence survives a restart and is independent of a later pin edit", () => {
  const positions = ["project:c", "project:b\nshared:folder:notes", "project:offline"];
  writeSavedSetting("sidebar.folderOrder", positions);
  writeSavedSetting("sidebar.folderOrderMode", "manual");
  resetSavedSettings();
  writeSavedSetting("sidebar.pinnedFolders", ["project:b"]);
  expect(readSavedSetting("sidebar.folderOrder")).toEqual(positions);
  expect(readSavedSetting("sidebar.folderOrderMode")).toBe("manual");
  writeSavedSetting("sidebar.folderOrderMode", "automatic");
  resetSavedSettings();
  expect(readSavedSetting("sidebar.folderOrderMode")).toBe("automatic");
  expect(readSavedSetting("sidebar.folderOrder")).toEqual(positions);
});

test("shortcuts survive a restart outside the keys earlier versions sync and follow other windows", () => {
  const choices = { "layout.sidebar": "Ctrl+J", "session.new": null };
  writeSavedSetting("keyboard.shortcuts", choices);
  resetSavedSettings();
  expect(readSavedSetting("keyboard.shortcuts")).toEqual(choices);
  expect(localStorage.getItem(key("keyboard.shortcuts"))).toBeNull();
  const { result } = renderHook(() => useSavedSetting("keyboard.shortcuts"));
  const name = "whaleshark.keyboard.shortcuts";
  localStorage.setItem(name, JSON.stringify({ value: {} }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: name }));
  });
  expect(result.current[0]).toEqual({});
});

test("conditional slots stay local, survive restart and follow other windows until reassigned", () => {
  const slot = "layout.tools/3";
  const name = "whaleshark.keyboard.conditions";
  const rule = { keys: "Ctrl+Alt+Y", when: "inComposer" };
  const bindings = { "future.action": "Hyper+K", [slot]: rule, "layout.bottom": null };
  writeBindings(bindings);
  expect(localStorage.getItem(name)).toBe(JSON.stringify({ [slot]: rule }));
  expect(localStorage.getItem(key("keyboard.conditions"))).toBeNull();
  resetSavedSettings();
  expect(readBindings()).toEqual(bindings);
  const legacy = readSavedSetting("keyboard.shortcuts");
  expect(legacy).toEqual({ ...bindings, [slot]: null });
  expect(Object.keys(legacy)).toEqual(Object.keys(bindings));
  const { result } = renderHook(() => useBindings());
  const other = { ...rule, when: "inTerminal" };
  localStorage.setItem(name, JSON.stringify({ [slot]: other }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: name }));
  });
  expect(result.current[0][slot]).toEqual(other);
  act(() => writeSavedSetting("keyboard.shortcuts", { ...legacy, [slot]: "Alt+Q" }));
  expect(result.current[0][slot]).toBe("Alt+Q");
  act(() => writeSavedSetting("keyboard.shortcuts", legacy));
  expect(result.current[0][slot]).toBeNull();
  expect(readBindings()["future.action"]).toBe("Hyper+K");
});

test("reusing a removed slot leaves unfamiliar rules alone and cannot revive its old condition", () => {
  const name = "whaleshark.keyboard.conditions";
  const slot = "layout.bottom/2";
  const later = { keys: "Hyper+9", when: "later", extra: 42 };
  writeBindings({ [slot]: { keys: "Alt+Y", when: "inTerminal" } });
  writeSavedSetting("keyboard.shortcuts", {});
  writeSavedSetting("keyboard.shortcuts", { [slot]: null });
  expect(readBindings()[slot]).toBeNull();
  writeBindings({ [slot]: { keys: "Ctrl+Alt+Y", when: "inTerminal" }, future: later });
  writeBindings({ future: readBindings().future! });
  expect(localStorage.getItem(name)).toBe(JSON.stringify({ future: later }));
  writeBindings({ ...readBindings(), [slot]: "Alt+9" });
  expect(readBindings()[slot]).toBe("Alt+9");
  writeSavedSetting("keyboard.shortcuts", { [slot]: null, future: null });
  expect(readBindings()).toEqual({ [slot]: null, future: later });
  for (const text of ["{", "[]", JSON.stringify({ [slot]: { keys: "Alt+Y" } })]) {
    localStorage.setItem(name, text);
    expect(readBindings()[slot]).toBeNull();
  }
});
