import { afterEach, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { initAppearance } from "./appearance";
import { nextZoom, zoomSteps } from "./zoom";

function fakeWindow(factor = 1) {
  const zoom = { get: () => factor, set: vi.fn((next: number) => void (factor = next)) };
  let density = factor;
  const byKeys = (next: number) => {
    factor = next;
    vi.stubGlobal("devicePixelRatio", (density += 1));
    window.dispatchEvent(new Event("resize"));
  };
  return { zoom, byKeys };
}

const scale = () => document.documentElement.style.getPropertyValue("--ui-scale");

afterEach(() => {
  initAppearance();
  vi.unstubAllGlobals();
});

test("in a plain browser the page scales itself, within what it can do", () => {
  initAppearance();
  expect(zoomSteps()).toEqual([80, 90, 100, 110, 125]);
  writeSavedSetting("interfaceSize", 90);
  expect(scale()).toBe("0.9");
  expect([nextZoom(92, -1), nextZoom(92, 1), nextZoom(125, 1), nextZoom(80, -1)]).toEqual([
    90,
    100,
    undefined,
    undefined,
  ]);
});

test("a window that zooms takes the setting, and the page adds nothing", () => {
  const { zoom } = fakeWindow();
  initAppearance(zoom);
  writeSavedSetting("interfaceSize", 150);
  expect(zoom.set).toHaveBeenLastCalledWith(1.5);
  expect(scale()).toBe("1");
});

test.each([
  [undefined, 5, 200],
  ["compact", 1, 92],
  ["comfortable", 1.25, 135],
  [undefined, 1.2, 120],
])("the first start with %s and the window at %s keeps the size seen", (word, factor, zoom) => {
  if (word)
    localStorage.setItem("whaleshark.setting.interfaceSize", JSON.stringify({ value: word }));
  const window = fakeWindow(factor).zoom;
  initAppearance(window);
  expect(readSavedSetting("interfaceSize")).toBe(zoom);
  expect(window.get()).toBeCloseTo(zoom / 100);
  initAppearance(window);
  expect(readSavedSetting("interfaceSize")).toBe(zoom);
});

test("a zoom by keys is one step of the setting, and going back to full size is its default", () => {
  const { zoom, byKeys } = fakeWindow();
  initAppearance(zoom);
  byKeys(1.095);
  expect(readSavedSetting("interfaceSize")).toBe(110);
  expect(zoom.get()).toBe(1.1);
  byKeys(1.2);
  expect(readSavedSetting("interfaceSize")).toBe(125);
  byKeys(1);
  expect(readSavedSetting("interfaceSize")).toBe(100);
  writeSavedSetting("interfaceSize", 200);
  byKeys(2.2);
  expect([readSavedSetting("interfaceSize"), zoom.get()]).toEqual([200, 2]);
});
