import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { rememberedPlace, rememberPlace } from "./window-memory";

const screens = [
  { x: 0, y: 0, width: 1920, height: 1080 },
  { x: 1920, y: 0, width: 2560, height: 1440 },
];
const bounds = { x: 2000, y: 60, width: 1300, height: 900 };
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "whaleshark-window-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function close(on?: "maximised" | "fullscreen" | "minimised", at = bounds) {
  const log = vi.fn();
  rememberPlace(
    folder,
    {
      getNormalBounds: () => at,
      isMaximized: () => on === "maximised",
      isFullScreen: () => on === "fullscreen",
      isMinimized: () => on === "minimised",
    },
    log,
  );
  return log;
}

describe("the window that was closed last", () => {
  test.each([
    [undefined, "normal"],
    ["maximised", "maximised"],
    ["fullscreen", "normal"],
    ["minimised", "normal"],
  ] as const)("opens again where it was: %s", (state, expected) => {
    close(state);
    expect(rememberedPlace(folder, screens)).toEqual({ bounds, state: expected });
  });

  test.each([
    ["its screen is gone", bounds],
    ["its top edge is above the screen", { ...bounds, x: 100, y: -40 }],
    ["only a corner of it shows", { ...bounds, x: 1850 }],
  ])("keeps only its size when %s", (_, at) => {
    close(undefined, at);
    expect(rememberedPlace(folder, screens.slice(0, 1))?.bounds).toEqual({
      width: 1300,
      height: 900,
    });
  });

  test("keeps its size while no screen is there", () => {
    close();
    expect(rememberedPlace(folder, [])?.bounds).toEqual({ width: 1300, height: 900 });
  });

  test("drops the position when shrinking the window puts its top edge off screen", () => {
    close(undefined, { ...bounds, x: -1600, width: 2100 });
    const remaining = { x: 0, y: 0, width: 1280, height: 960 };
    expect(rememberedPlace(folder, [remaining])?.bounds).toEqual({ width: 1280, height: 900 });
  });

  test("is no larger than the screen", () => {
    close(undefined, { x: 0, y: 0, width: 3000, height: 2000 });
    expect(rememberedPlace(folder, screens.slice(0, 1))?.bounds).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
  });

  test("is not known at first or from a damaged file, and the next one is kept", () => {
    expect(rememberedPlace(folder, screens)).toBeUndefined();
    writeFileSync(join(folder, "window-place"), "{");
    expect(rememberedPlace(folder, screens)).toBeUndefined();
    writeFileSync(join(folder, "window-place"), "1".repeat(1000));
    expect(rememberedPlace(folder, screens)).toBeUndefined();
    close();
    expect(rememberedPlace(folder, screens)?.bounds).toEqual(bounds);
  });

  test("a folder that cannot be written is only noted", () => {
    rmSync(folder, { recursive: true });
    expect(close()).toHaveBeenCalledOnce();
  });
});
