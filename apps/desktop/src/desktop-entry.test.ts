import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { desktopEntry } from "./desktop-entry";

let home: string, image: string, path: string, icon: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "ws-"));
  image = join(home, "App Image");
  path = join(home, "share/applications/whaleshark.desktop");
  icon = join(home, "icon");
  writeFileSync(icon, "png");
  writeFileSync(image, "");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const run = (action: "refresh" | "install", file?: string) =>
  desktopEntry(action, home, { APPIMAGE: file, XDG_DATA_HOME: join(home, "share") }, icon);
test("install quotes Exec, writes an icon and refreshes a moved image only after setup", () => {
  const special = join(home, 'a "`$\\%');
  writeFileSync(special, "");
  run("refresh", image);
  expect(existsSync(path)).toBe(false);
  expect(run("install", special)).toBeUndefined();
  const slash = "\\\\";
  expect(readFileSync(path, "utf8").split("\n")).toEqual([
    "[Desktop Entry]",
    "Type=Application",
    "Name=Whaleshark",
    'Exec="' + home + "/a " + slash + '"' + slash + "`" + slash + "$" + slash + slash + '%%" %U',
    "Icon=whaleshark",
    "Categories=Development;",
    "StartupWMClass=whaleshark",
    "Terminal=false",
    "X-Whaleshark-Entry=1",
    "",
  ]);
  expect(readFileSync(join(home, "share/icons/hicolor/512x512/apps/whaleshark.png"), "utf8")).toBe(
    "png",
  );
  run("refresh", image);
  expect(readFileSync(path, "utf8")).toContain('Exec="' + image + '" %U');
});
test("refresh gives the new path to the copy that starts the app at login, and to nothing else", () => {
  const login = join(home, ".config/autostart/whaleshark.desktop");
  mkdirSync(join(home, ".config/autostart"), { recursive: true });
  const text = (program: string, mark: string) =>
    `[Desktop Entry]\nExec=${program} --class=mine %U\nX-KDE-Added=1\n${mark}\n`;
  writeFileSync(login, text('"/old/a \\\\" b"', "X-Whaleshark-Entry=1"));
  run("refresh", image);
  expect(readFileSync(login, "utf8")).toBe(text(`"${image}"`, "X-Whaleshark-Entry=1"));
  const own = text('"/old"', "X-Other=1");
  writeFileSync(login, own);
  run("refresh", image);
  expect(readFileSync(login, "utf8")).toBe(own);
  expect(existsSync(path)).toBe(false);
});
test.each([
  ["", "/opt/old.AppImage", "\\s"],
  ["", '"/opt/old.AppImage"', "\\s"],
  [" ", "/opt/old.AppImage", " "],
  ["\t ", '"/opt/old.AppImage"', "\\t"],
])(
  "refresh preserves login spacing and arguments in Exec=%s%s%s--test",
  (space, old, separator) => {
    const login = join(home, ".config/autostart/whaleshark.desktop");
    mkdirSync(dirname(login), { recursive: true });
    const text = (program: string) =>
      `[Desktop Entry]\nX-Whaleshark-Entry=1\nExec=${space}${program}${separator}--test %U\n`;
    writeFileSync(login, text(old));
    run("refresh", image);
    expect(readFileSync(login, "utf8")).toBe(text(`"${image}"`));
  },
);

test("refresh replaces only the unquoted login program and preserves arguments and line endings", () => {
  const login = join(home, ".config/autostart/whaleshark.desktop");
  mkdirSync(dirname(login), { recursive: true });
  const text = (program: string, marker: string) =>
    `[Desktop Entry]\r\n${marker}\r\nExec=${program}\t--flag "two words" %U\r\n[Desktop Action Open]\r\nExec=/other\r\n`;
  const old = "/opt/Whaleshark.AppImage";
  const marker = "X-Whaleshark-Entry=1";
  writeFileSync(login, text(old, marker));
  run("refresh", image);
  expect(readFileSync(login, "utf8")).toBe(text(`"${image}"`, marker));
  for (const other of [
    text(old, ""),
    text(old, "") + marker,
    text(old, marker).replace("Exec=" + old, "Name=Other"),
  ]) {
    writeFileSync(login, other);
    run("refresh", image);
    expect(readFileSync(login, "utf8")).toBe(other);
  }
});

test("refresh replaces an icon that differs from the packaged one", () => {
  const installed = join(home, "share/icons/hicolor/512x512/apps/whaleshark.png");
  run("install", image);
  writeFileSync(icon, "new png");
  expect(run("refresh", image)).toBeUndefined();
  expect(readFileSync(installed, "utf8")).toBe("new png");
  rmSync(installed);
  run("refresh", image);
  expect(readFileSync(installed, "utf8")).toBe("new png");
});
test("preserves unmarked and oversized entries, including a marker outside the desktop group", () => {
  mkdirSync(join(home, "share/applications"), { recursive: true });
  const marked = "[Desktop Entry]\nX-Whaleshark-Entry=1\n";
  for (const text of [
    "mine",
    "[Desktop Entry]\n[Other]\nX-Whaleshark-Entry=1",
    marked.padEnd(65537),
  ]) {
    writeFileSync(path, text);
    expect(run("install", image)).toContain("left alone");
    run("refresh", image);
    expect(readFileSync(path, "utf8")).toBe(text);
  }
  writeFileSync(path, marked.padEnd(65536));
  run("refresh", image);
  expect(readFileSync(path, "utf8")).toContain("Exec=");
});
test("rejects missing, non-file, relative and control character paths", () => {
  writeFileSync(image + "\n", "");
  for (const file of [undefined, home, image + "x", "icon", image + "\n"]) {
    expect(run("install", file)).toContain("APPIMAGE");
    expect(existsSync(path)).toBe(false);
  }
});
