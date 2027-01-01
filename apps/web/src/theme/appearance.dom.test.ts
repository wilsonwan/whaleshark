import { readFileSync } from "node:fs";
import { colourThemeSchema, savedSettings } from "@whaleshark/protocol";
import { ownKept } from "../saved-settings";
import { importTheme } from "./theme-file";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import {
  customThemes,
  previewTheme,
  saveCustomTheme,
  terminalTheme,
  getAppearance,
  initAppearance,
  subscribeAppearance,
} from "./appearance";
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
  previewTheme();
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

describe("the colours of changes", () => {
  const changes = ["add", "del"].flatMap((side) =>
    ["bg", "fg", "word"].map((part) => `--diff-${side}-${part}`),
  );
  const value = (name: string) => root.style.getPropertyValue(name);
  const element = (colours?: "blue-orange", light = "Original") => {
    const own = document.createElement("div");
    applyColours(own, { light, dark: "Original", own: new Map() }, colours);
    return own.style;
  };

  test("blue and orange reach the document root at once, and going back leaves nothing", () => {
    initAppearance();
    const before = root.style.cssText;
    expect(changes.map(value)).toEqual(changes.map(() => ""));
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);
    writeSavedSetting("changes.colours", "blue-orange");
    unsubscribe();
    expect(listener).toHaveBeenCalledOnce();
    expect(changes.map(value)).toEqual([
      "light-dark(#ecf4ff, #12233f)",
      "light-dark(#1b4fa8, #8fbcff)",
      "light-dark(#bcd7ff, #244a80)",
      "light-dark(#fff3e6, #33200f)",
      "light-dark(#8f4700, #ffb26b)",
      "light-dark(#ffd2a3, #6b4115)",
    ]);
    expect(value("--status-error")).toBe("");
    writeSavedSetting("changes.colours", "red-green");
    expect(root.style.cssText).toBe(before);
  });

  test("a choice from another window is followed", () => {
    initAppearance();
    writeSavedSetting("changes.colours", "blue-orange");
    const key = Object.keys(localStorage).find((name) => name.endsWith("changes.colours"))!;
    const chosen = localStorage.getItem(key)!;
    writeSavedSetting("changes.colours", "red-green");
    expect(value("--diff-add-bg")).toBe("");
    localStorage.setItem(key, chosen);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(value("--diff-add-bg")).toContain("#ecf4ff");
  });

  test("the other themes take them too, and keep the colours that are not of changes", () => {
    const usual = element(undefined, "Paper");
    const other = element("blue-orange", "Paper");
    for (const name of changes) {
      expect(other.getPropertyValue(name)).not.toBe(usual.getPropertyValue(name));
      expect(other.getPropertyValue(name)).toMatch(/^light-dark\(#[a-f0-9]{6}, #[a-f0-9]{6}\)$/);
    }
    for (const name of ["--status-error", "--status-done", "--github-open", "--github-closed"])
      expect(other.getPropertyValue(name)).toBe(usual.getPropertyValue(name));
  });

  test("the terminal keeps its colours", () => {
    writeSavedSetting("theme.light", "Paper");
    writeSavedSetting("theme", "light");
    initAppearance();
    const before = terminalTheme();
    writeSavedSetting("changes.colours", "blue-orange");
    expect(terminalTheme()).toEqual(before);
  });
});

test.each(["light", "dark"] as const)(
  "a %s preview is local and restores the latest choice",
  (scheme) => {
    writeSavedSetting("theme", scheme === "light" ? "dark" : "light");
    initAppearance();
    const write = vi.spyOn(Storage.prototype, "setItem");
    const theme = { ...presets[scheme][1]!, selection: "#777777" };
    previewTheme(theme);
    expect(root.dataset.mode).toBe(scheme);
    expect(getAppearance().mode).toBe(scheme);
    expect(root.style.getPropertyValue("--bg-window")).toContain(theme.background);
    expect(write).not.toHaveBeenCalled();
    writeSavedSetting("theme", "system");
    writeSavedSetting("theme.dark", "Ember");
    expect(root.dataset.mode).toBe(scheme);
    previewTheme();
    expect(root.dataset.mode).toBe("system");
    expect(root.style.getPropertyValue("--bg-window")).toContain(presets.dark[3]!.background);
  },
);

test("selection and terminal overrides round-trip beside the unchanged base", () => {
  const base = presets.dark[1]!;
  const terminal = Array<string | null>(16).fill("#123456");
  const value = { ...base, terminal, selection: "#abcdef" };
  saveCustomTheme("night", value);
  expect(customThemes().get("night")).toEqual(value);
  expect(ownKept.get("colourTheme/night")?.value).toEqual(base);
  expect(ownKept.get("colourTheme/night/selection")?.value).toBe(value.selection);
  for (const invalid of ["#abc", "#abcdef44", 123, null]) {
    ownKept.change("colourTheme/night/selection", invalid);
    expect(customThemes().get("night")).toEqual({ ...base, terminal });
  }
  saveCustomTheme("night", value);
  saveCustomTheme("night", { ...base, terminal });
  expect(ownKept.get("colourTheme/night/selection")?.value).toBeNull();
  expect(ownKept.get("colourTheme/night/terminal")?.value).toEqual(terminal);
});

test("terminal colours travel separately so earlier apps can still read the theme", () => {
  const theme = importTheme(
    JSON.stringify({
      colors: {
        "editor.background": "#ffffff",
        foreground: "#111111",
        "terminal.ansiGreen": "#004400",
        "terminal.ansiBrightGreen": "#00ff00",
      },
    }),
  );
  saveCustomTheme("forest", theme);
  expect(customThemes().get("forest")).toEqual(theme);
  expect(ownKept.get("colourTheme/forest")?.value).toEqual(
    colourThemeSchema.parse(ownKept.get("colourTheme/forest")?.value),
  );
  writeSavedSetting("theme", "light");
  writeSavedSetting("theme.light", "forest");
  initAppearance();
  expect(terminalTheme()).toMatchObject({ green: "#004400", brightGreen: "#00ff00" });
  saveCustomTheme("forest", null);
  expect(ownKept.get("colourTheme/forest/terminal")?.value).toBeNull();
});

describe("how fast panels move", () => {
  const movement = () => root.style.getPropertyValue("--motion-panel");

  test("the saved value is on the root from the start, and a change is there at once without a new appearance", () => {
    writeSavedSetting("panels.duration", 320);
    initAppearance();
    expect(movement()).toBe("320ms");
    const listener = vi.fn();
    const unsubscribe = subscribeAppearance(listener);
    const before = getAppearance();
    writeSavedSetting("panels.duration", 400);
    expect(movement()).toBe("400ms");
    writeSavedSetting("panels.duration", 0);
    expect(movement()).toBe("0ms");
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
    expect(getAppearance()).toBe(before);
  });

  test("a choice from another window is followed", () => {
    initAppearance();
    writeSavedSetting("panels.duration", 250);
    const key = Object.keys(localStorage).find((name) => name.endsWith("panels.duration"))!;
    const chosen = localStorage.getItem(key)!;
    writeSavedSetting("panels.duration", 190);
    localStorage.setItem(key, chosen);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    expect(movement()).toBe("250ms");
  });

  test("without a choice it is what the stylesheet says", () => {
    initAppearance();
    const stylesheet = readFileSync("apps/web/src/theme/tokens.css", "utf8");
    const { initial } = savedSettings["panels.duration"];
    expect(stylesheet).toContain(`--motion-panel: ${initial}ms;`);
    expect(movement()).toBe(`${initial}ms`);
  });
});

test("syntax follows both theme choices and remote updates independently of the base and terminal", () => {
  const base = { ...presets.light[1]!, name: "Fern" };
  const syntax = { keyword: "#182935", comment: "#102340", italicComments: true };
  const key = "colourTheme/fern";
  const value = (token: string) => root.style.getPropertyValue(token);
  const terminal = Array.from({ length: 16 }, (_, i) => (i === 2 ? "#428144" : null));
  saveCustomTheme("fern", { ...base, terminal, syntax });
  expect(ownKept.get(key)?.value).toEqual(colourThemeSchema.parse(base));
  expect(ownKept.get(key + "/syntax")?.value).toEqual(syntax);
  expect(ownKept.get(key + "/terminal")?.value).toEqual(terminal);
  initAppearance();
  writeSavedSetting("theme.light", "fern");
  const muted = value("--text-muted");
  expect(value("--syn-kw")).toBe("light-dark(#182935, #c4b5fd)");
  expect(value("--syn-comment")).toBe("light-dark(#102340, #97a1b1)");
  expect(value("--comment-light")).toBe("italic");
  expect(value("--comment-dark")).toBe("");
  const remote = "whaleshark.setting." + key + "/syntax";
  localStorage.setItem(
    remote,
    JSON.stringify({ value: { comment: "#342204", keyword: "red", italicComments: "true" } }),
  );
  window.dispatchEvent(new StorageEvent("storage", { key: remote }));
  expect(customThemes().get("fern")?.syntax).toEqual({ comment: "#342204" });
  expect(value("--syn-comment")).toContain("#342204");
  expect(value("--syn-kw")).not.toContain("#182935");
  expect(value("--comment-light")).toBe("");
  expect(value("--text-muted")).toBe(muted);
  ownKept.change(key + "/syntax", ["invalid"]);
  expect(customThemes().get("fern")).toEqual({ ...base, terminal });
  expect(value("--syn-comment")).not.toContain("#342204");
  saveCustomTheme("fern", null);
  expect(ownKept.get(key + "/syntax")?.value).toBeNull();
  expect(value("--syn-comment")).toBe("");
});

test("a malformed extra cannot masquerade as a saved theme", () => {
  saveCustomTheme("sky", presets.dark[1]!);
  ownKept.change("colourTheme/sky/syntax", presets.light[2]!);
  expect([...customThemes()]).toEqual([["sky", presets.dark[1]]]);
});
