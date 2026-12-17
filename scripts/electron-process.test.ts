import { expect, test } from "vite-plus/test";
import { checkDisplay } from "./electron-process.ts";

const x11 = ["--ozone-platform=x11"];

test.each([
  ["both displays", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }, { virtual: false, args: x11 }],
  ["X11 alone", { DISPLAY: ":0" }, { virtual: false, args: x11 }],
  ["Wayland alone", { WAYLAND_DISPLAY: "wayland-0" }, { virtual: false, args: [] }],
  ["no display", {}, { virtual: true, args: x11 }],
])("a check on Linux with %s", (_name, env, display) => {
  expect(checkDisplay(env, "linux")).toEqual(display);
});

test.each(["win32", "darwin"] as const)("a check on %s uses its own display", (platform) => {
  expect(checkDisplay({}, platform)).toEqual({ virtual: false, args: [] });
});
