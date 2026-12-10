import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  defaultAppearance,
  getAppearance,
  initAppearance,
  parseAppearance,
  setAppearance,
  storageKey,
  subscribeAppearance,
} from "./appearance";

const root = document.documentElement;

function rootState() {
  return { mode: root.dataset.mode, font: root.dataset.font, scale: root.dataset.scale };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("appearance", () => {
  test("uses the defaults when nothing is stored", () => {
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "system", font: "geist", scale: "default" });
    expect(rootState()).toEqual({ mode: "system", font: "geist", scale: "default" });
  });

  test("restores stored values onto the root", () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ mode: "dark", font: "inter", scale: "compact" }),
    );
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "dark", font: "inter", scale: "compact" });
    expect(rootState()).toEqual({ mode: "dark", font: "inter", scale: "compact" });
  });

  test("falls back per value when a stored value is unknown", () => {
    localStorage.setItem(storageKey, JSON.stringify({ mode: "sepia", font: "system", scale: 2 }));
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "system", font: "system", scale: "default" });
  });

  test.each(["not json", "null", "42", '"dark"', "[]", ""])(
    "falls back to the defaults for the stored value %j",
    (stored) => {
      expect(parseAppearance(stored)).toEqual(defaultAppearance);
    },
  );

  test("falls back to the defaults when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => initAppearance()).not.toThrow();
    expect(getAppearance()).toEqual(defaultAppearance);
    expect(() => setAppearance({ mode: "dark" })).not.toThrow();
    expect(root.dataset.mode).toBe("dark");
  });

  test("falls back to the defaults when storage is missing", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => initAppearance()).not.toThrow();
    expect(getAppearance()).toEqual(defaultAppearance);
    expect(() => setAppearance({ scale: "comfortable" })).not.toThrow();
    expect(root.dataset.scale).toBe("comfortable");
  });

  test("a change reaches the document root, is stored and is announced", () => {
    initAppearance();
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);
    setAppearance({ mode: "light" });
    setAppearance({ font: "system" });
    setAppearance({ scale: "comfortable" });
    unsubscribe();
    expect(rootState()).toEqual({ mode: "light", font: "system", scale: "comfortable" });
    expect(JSON.parse(localStorage.getItem(storageKey) ?? "null")).toEqual({
      mode: "light",
      font: "system",
      scale: "comfortable",
    });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  test("an unknown value in a change is ignored", () => {
    initAppearance();
    setAppearance({ mode: "sepia" as never });
    expect(root.dataset.mode).toBe("system");
  });
});
