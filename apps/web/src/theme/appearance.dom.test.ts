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
  const { mode, font, scale, messageSize, codeSize, codeFont } = root.dataset;
  return { mode, font, scale, messageSize, codeSize, codeFont };
}

const sizes = { messageSize: "default", codeSize: "default", codeFont: "match" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("appearance", () => {
  test("uses the defaults when nothing is stored", () => {
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "system", font: "geist", scale: "default", ...sizes });
    expect(rootState()).toEqual({ mode: "system", font: "geist", scale: "default", ...sizes });
  });

  test("restores stored values onto the root", () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        mode: "dark",
        font: "inter",
        scale: "compact",
        messageSize: "large",
        codeSize: "small",
        codeFont: "jetbrains-mono",
      }),
    );
    initAppearance();
    const stored = {
      mode: "dark",
      font: "inter",
      scale: "compact",
      messageSize: "large",
      codeSize: "small",
      codeFont: "jetbrains-mono",
    };
    expect(getAppearance()).toEqual(stored);
    expect(rootState()).toEqual(stored);
  });

  test("falls back per value when a stored value is unknown", () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ mode: "sepia", font: "system", scale: 2, messageSize: "huge", codeFont: 1 }),
    );
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "system", font: "system", scale: "default", ...sizes });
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
    setAppearance({ messageSize: "larger", codeSize: "large", codeFont: "system" });
    setAppearance({ codeFont: "system" });
    unsubscribe();
    const changed = {
      mode: "light",
      font: "system",
      scale: "comfortable",
      messageSize: "larger",
      codeSize: "large",
      codeFont: "system",
    };
    expect(rootState()).toEqual(changed);
    expect(JSON.parse(localStorage.getItem(storageKey) ?? "null")).toEqual(changed);
    expect(listener).toHaveBeenCalledTimes(4);
  });

  test("an unknown value in a change is ignored", () => {
    initAppearance();
    setAppearance({ mode: "sepia" as never });
    expect(root.dataset.mode).toBe("system");
  });
});
