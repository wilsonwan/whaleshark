import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  readSavedSetting,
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
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(refuse);
    if (refused === "both") vi.spyOn(Storage.prototype, "getItem").mockImplementation(refuse);
    writeSavedSetting("readAloud.speed", 2);
    expect(readSavedSetting("readAloud.speed")).toBe(2);
    resetSavedSettings();
    expect(readSavedSetting("readAloud.speed")).toBe(refused === "both" ? 1 : 1.25);
  },
);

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
