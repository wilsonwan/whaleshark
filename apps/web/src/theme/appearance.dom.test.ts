import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { getAppearance, initAppearance, subscribeAppearance } from "./appearance";

const root = document.documentElement;

function rootState() {
  const { mode, font, codeFont } = root.dataset;
  const variable = (name: string) => Number.parseFloat(root.style.getPropertyValue(name));
  return {
    mode,
    font,
    zoom: variable("--ui-scale") * 100,
    messageSize: variable("--message-size"),
    codeSize: variable("--code-size"),
    codeFont,
  };
}

const sizes = { zoom: 100, messageSize: 15, codeSize: 13, codeFont: "match" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("appearance", () => {
  test("uses the defaults when nothing is stored", () => {
    initAppearance();
    expect(getAppearance()).toEqual({ mode: "system", font: "geist", ...sizes });
    expect(rootState()).toEqual({ mode: "system", font: "geist", ...sizes });
  });

  test("restores saved values onto the root", () => {
    writeSavedSetting("theme", "dark");
    writeSavedSetting("font", "inter");
    writeSavedSetting("interfaceSize", 90);
    writeSavedSetting("messageTextSize", 16);
    writeSavedSetting("codeTextSize", 11);
    writeSavedSetting("codeFont", "jetbrains-mono");
    initAppearance();
    const saved = {
      mode: "dark",
      font: "inter",
      zoom: 90,
      messageSize: 16,
      codeSize: 11,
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
    expect(getAppearance()).toEqual({ mode: "system", font: "geist", ...sizes });
    expect(() => writeSavedSetting("theme", "dark")).not.toThrow();
    expect(root.dataset.mode).toBe("dark");
  });

  test("a change reaches the document root, is stored and is announced, and choosing the same again is no change", () => {
    initAppearance();
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);
    writeSavedSetting("theme", "light");
    writeSavedSetting("font", "system");
    writeSavedSetting("interfaceSize", 125);
    writeSavedSetting("messageTextSize", 18);
    writeSavedSetting("codeTextSize", 14);
    writeSavedSetting("codeFont", "system");
    writeSavedSetting("codeFont", "system");
    unsubscribe();
    const changed = {
      mode: "light",
      font: "system",
      zoom: 125,
      messageSize: 18,
      codeSize: 14,
      codeFont: "system",
    };
    expect(rootState()).toEqual(changed);
    expect(readSavedSetting("codeFont")).toBe("system");
    expect(listener).toHaveBeenCalledTimes(6);
  });

  test("an unknown value in a change is ignored", () => {
    initAppearance();
    writeSavedSetting("theme", "sepia" as never);
    expect(root.dataset.mode).toBe("system");
  });
});
