import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { checkSize, fromDesktop } from "./desktop-package.ts";
import { checkArchive, checkEntry, newestImage, packageEnv } from "./package-check.ts";

test("the desktop version follows the server version", () => {
  const version = (path: string) => (fromDesktop(path) as { version: string }).version;
  expect(version("./package.json")).toBe(version("../server/package.json"));
});
test("selects the newest AppImage and bounds its size", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  expect(() => newestImage(root)).toThrow();
  for (const name of ["old.AppImage", "new.AppImage", "other"]) writeFileSync(join(root, name), "");
  utimesSync(join(root, "old.AppImage"), 0, 0);
  expect(newestImage(root)).toBe(join(root, "new.AppImage"));
  checkSize(256 * 1024 * 1024);
  expect(() => checkSize(256 * 1024 * 1024 + 1)).toThrow();
});
test("only the built desktop and web app belong in the archive", () => {
  const files = [
    "/package.json",
    "/dist",
    "/dist/main.cjs",
    "/dist/preload.cjs",
    "/web",
    "/web/index.html",
    "/web/assets",
    "/web/assets/index.js",
  ];
  checkArchive(files);
  expect(() => checkArchive(files.slice(1))).toThrow();
  expect(() => checkArchive([...files, "/node_modules"])).toThrow();
});
test("the desktop command supplies the class and keeps the sandbox", () => {
  checkEntry("Exec=AppRun --class=whaleshark %U");
  for (const command of [
    "Exec=AppRun",
    "Exec=AppRun --class=whaleshark --no-sandbox",
    "Exec=AppRun --class=whaleshark-x",
  ])
    expect(() => checkEntry(command)).toThrow();
});
test("package processes inherit the display but have fresh storage and runtime folders", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = packageEnv(root, {
    HOME: "/other",
    XDG_RUNTIME_DIR: "/other",
    WAYLAND_DISPLAY: "wayland-1",
    DBUS_SESSION_BUS_ADDRESS: "other",
  });
  expect(env.WAYLAND_DISPLAY).toBe("/other/wayland-1");
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBeUndefined();
  for (const key of [
    "HOME",
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
  ])
    expect(env[key]?.startsWith(root + "/")).toBe(true);
});
