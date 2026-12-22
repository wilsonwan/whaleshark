import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { getAppearance, initAppearance, subscribeAppearance } from "./appearance";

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

  test("restores saved values onto the root", () => {
    writeSavedSetting("theme", "dark");
    writeSavedSetting("font", "inter");
    writeSavedSetting("interfaceSize", "compact");
    writeSavedSetting("messageTextSize", "large");
    writeSavedSetting("codeTextSize", "small");
    writeSavedSetting("codeFont", "jetbrains-mono");
    initAppearance();
    const saved = {
      mode: "dark",
      font: "inter",
      scale: "compact",
      messageSize: "large",
      codeSize: "small",
      codeFont: "jetbrains-mono",
    };
    expect(getAppearance()).toEqual(saved);
    expect(rootState()).toEqual(saved);
  });

  test("follows a change made in another window", () => {
    initAppearance();
    localStorage.setItem("whaleshark.setting.theme", '{"value":"dark"}');
    window.dispatchEvent(new StorageEvent("storage", { key: "whaleshark.setting.theme" }));
    expect(root.dataset.mode).toBe("dark");
  });

  test("falls back to the defaults when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => initAppearance()).not.toThrow();
    expect(getAppearance()).toEqual({ mode: "system", font: "geist", scale: "default", ...sizes });
    expect(() => writeSavedSetting("theme", "dark")).not.toThrow();
    expect(root.dataset.mode).toBe("dark");
  });

  test("a change reaches the document root, is stored and is announced", () => {
    initAppearance();
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);
    writeSavedSetting("theme", "light");
    writeSavedSetting("font", "system");
    writeSavedSetting("interfaceSize", "comfortable");
    writeSavedSetting("messageTextSize", "larger");
    writeSavedSetting("codeTextSize", "large");
    writeSavedSetting("codeFont", "system");
    writeSavedSetting("codeFont", "system");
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
    expect(readSavedSetting("codeFont")).toBe("system");
    expect(listener).toHaveBeenCalledTimes(7);
  });

  test("an unknown value in a change is ignored", () => {
    initAppearance();
    writeSavedSetting("theme", "sepia" as never);
    expect(root.dataset.mode).toBe("system");
  });
});
