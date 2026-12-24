import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { setWindowSize } from "../test/app";
import {
  defaultLayout,
  getLayout,
  initLayout,
  layoutStorageKey,
  setToolsWidth,
  toggleBottom,
  sidebarShown,
  toggleSidebar,
  toggleTools,
} from "./layout";

function stored() {
  return JSON.parse(localStorage.getItem(layoutStorageKey) ?? "null");
}

beforeEach(() => {
  setWindowSize(1440, 900, false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("stored layout", () => {
  test("restores stored panes and saved sizes", () => {
    const layout = {
      sidebar: false,
      tools: true,
      bottom: true,
      sidebarWidth: 360,
      toolsWidth: 500,
      bottomHeight: 300,
      drawer: "archived",
    };
    const { sidebarWidth, toolsWidth, bottomHeight, ...panes } = layout;
    localStorage.setItem(layoutStorageKey, JSON.stringify(panes));
    writeSavedSetting("sidebar.width", sidebarWidth);
    writeSavedSetting("tools.width", toolsWidth);
    writeSavedSetting("bottom.height", bottomHeight);
    initLayout();
    expect(getLayout().state).toEqual({ ...layout, sidebarOver: false });
  });

  test("uses the defaults when nothing or a value that is not valid is stored", () => {
    initLayout();
    expect(getLayout().state).toEqual(defaultLayout);
    localStorage.setItem(layoutStorageKey, "{ not json");
    initLayout();
    expect(getLayout().state).toEqual(defaultLayout);
  });

  test("falls back to the defaults when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => initLayout()).not.toThrow();
    expect(getLayout().state).toEqual(defaultLayout);
    expect(() => toggleBottom()).not.toThrow();
    expect(getLayout().state.bottom).toBe(true);
  });

  test("stores each change", () => {
    initLayout();
    toggleTools();
    expect(stored()).toMatchObject({ tools: true });
    toggleBottom();
    expect(stored()).toMatchObject({ tools: true, bottom: true });
    toggleSidebar();
    expect(stored()).toMatchObject({ sidebar: false });
  });

  test("stores a size only when a drag ends", () => {
    initLayout();
    setToolsWidth(500, { persist: false });
    setToolsWidth(520, { persist: false });
    expect(getLayout().state.toolsWidth).toBe(520);
    expect(readSavedSetting("tools.width")).toBe(480);
    setToolsWidth(540);
    expect(readSavedSetting("tools.width")).toBe(540);
  });

  test("follows a size changed in another window, and keeps its own panes", () => {
    initLayout();
    toggleTools();
    localStorage.setItem("whaleshark.setting.tools.width", '{"value":555}');
    window.dispatchEvent(new StorageEvent("storage", { key: "whaleshark.setting.tools.width" }));
    expect(getLayout().state).toMatchObject({ tools: true, toolsWidth: 555 });
  });

  test("keeps the sizes an earlier version stored under its key", () => {
    localStorage.setItem(layoutStorageKey, JSON.stringify({ sidebar: true, toolsWidth: 500 }));
    initLayout();
    toggleSidebar();
    expect(stored()).toMatchObject({ sidebar: false, toolsWidth: 500 });
  });

  test("a window too narrow at start for both the sidebar and the tools pane gives the tools pane its place", () => {
    localStorage.setItem(layoutStorageKey, JSON.stringify({ sidebar: true, tools: true }));
    setWindowSize(900, 700, false);
    initLayout();
    const { state, window: size } = getLayout();
    expect(sidebarShown(state, size)).toBe(false);
  });

  test("a window narrowed while both are shown hides the sidebar until it is wide again", () => {
    initLayout();
    toggleTools();
    const shown = () => sidebarShown(getLayout().state, getLayout().window);
    setWindowSize(1100);
    expect(shown()).toBe(false);
    expect(stored()).toMatchObject({ sidebar: true, tools: true });
    setWindowSize(1440);
    expect(shown()).toBe(true);
    expect(getLayout().window).toEqual({ width: 1440, height: 900 });
  });

  test("a sidebar opened over a small window does not open again the next time it is small", () => {
    initLayout();
    const shown = () => sidebarShown(getLayout().state, getLayout().window);
    setWindowSize(480);
    toggleSidebar();
    expect(shown()).toBe(true);
    expect(stored()).toMatchObject({ sidebar: true });
    setWindowSize(1440);
    setWindowSize(480);
    expect(shown()).toBe(false);
  });
});
