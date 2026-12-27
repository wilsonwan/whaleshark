import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { getAppearance, initAppearance, subscribeAppearance } from "./appearance";
import { applyColours, presets } from "./colours";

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
});

test("both saved themes are ready before rendering and reset without stale overrides", () => {
  writeSavedSetting("theme.light", "Paper");
  writeSavedSetting("theme.dark", "Midnight");
  initAppearance();
  const background = () => root.style.getPropertyValue("--bg-window");
  expect(background()).toBe("light-dark(#f4ebda, #081629)");
  writeSavedSetting("theme.light", "Original");
  writeSavedSetting("theme.dark", "Original");
  expect(background()).toBe("");
});

test("Original light keeps its GitHub and Ultracode colours alongside a custom dark theme", () => {
  const element = document.createElement("div");
  const dark = { ...presets.dark[0]!, name: "Dusk", background: "#123456" };
  applyColours(element, { light: "Original", dark: "custom", own: new Map([["custom", dark]]) });
  const value = (key: string) => element.style.getPropertyValue(key);
  expect(value("--bg-window")).toContain("#123456");
  expect(value("--github-open")).toMatch(/^light-dark\(#1a7f37,/);
  expect(value("--github-merged")).toMatch(/^light-dark\(#8250df,/);
  expect(value("--ultracode-6")).toMatch(/^light-dark\(#935d00,/);
});
