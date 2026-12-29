import { expect, test } from "vite-plus/test";
import { checkDisplay, onDisplay } from "./electron-process.ts";

const x11 = ["--ozone-platform=x11"];

test.each([
  ["both displays", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }, { virtual: false, args: x11 }],
  ["Wayland alone", { WAYLAND_DISPLAY: "wayland-0" }, { virtual: false, args: [] }],
  ["no display", {}, { virtual: true, args: x11 }],
])("a check on Linux with %s", (_name, env, display) => {
  expect(checkDisplay(env, "linux")).toEqual(display);
});

test("a check away from Linux uses its own display", () => {
  expect(checkDisplay({}, "darwin")).toEqual({ virtual: false, args: [] });
});

test("a check without a display brings its own screen, whatever size the machine would give it", () => {
  expect(onDisplay("app", ["--smoke"], { virtual: true, args: x11 })).toEqual([
    "xvfb-run",
    ["-a", "-s", "-screen 0 1280x1024x24 -noreset", "app", "--smoke"],
  ]);
  const large = onDisplay("app", [], { virtual: true, args: x11 }, "1600x1000");
  expect(large[1]).toContain("-screen 0 1600x1000x24 -noreset");
});

test("a check on a real display starts the app itself", () => {
  const started = ["app", ["--smoke"]];
  expect(onDisplay("app", ["--smoke"], { virtual: false, args: x11 })).toEqual(started);
  expect(onDisplay("app", ["--smoke"])).toEqual(started);
});
