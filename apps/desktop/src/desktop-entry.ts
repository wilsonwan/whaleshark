import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { readBounded } from "./bounded-file";

const marker = "X-Whaleshark-Entry=1";
const unchanged = "The existing applications menu entry was left alone.";

function replace(path: string, write: (temporary: string) => void) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID();
  try {
    write(temporary);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function sameFile(a: string, b: string) {
  return existsSync(b) && readFileSync(a).equals(readFileSync(b));
}

export function desktopEntry(
  action: "install" | "refresh",
  home: string,
  env: NodeJS.ProcessEnv,
  icon: string,
): string | undefined {
  const { APPIMAGE: image, XDG_DATA_HOME: data } = env;
  const root = data && isAbsolute(data) ? data : join(home, ".local/share");
  const path = join(root, "applications/whaleshark.desktop");
  const menuIcon = join(root, "icons/hicolor/512x512/apps/whaleshark.png");
  try {
    if (
      !image ||
      !isAbsolute(image) ||
      /\p{Cc}/u.test(image) ||
      !statSync(image, { throwIfNoEntry: false })?.isFile()
    ) {
      return "No applications menu entry was written because APPIMAGE must name an existing file by its absolute path without control characters.";
    }
    // Exec quoting is decoded after desktop string escapes. A literal percent is %%.
    const quoted = image
      .replace(/["`$\\]/g, "\\$&")
      .replaceAll("\\", "\\\\")
      .replaceAll("%", "%%");
    const exec = `Exec="${quoted}" %U`;
    try {
      const lines = readBounded(path, 64 * 1024).split(/\r?\n/);
      const start = lines.indexOf("[Desktop Entry]");
      const group = lines.slice(start + 1);
      const end = group.findIndex((line) => line.startsWith("["));
      const keys = group.slice(0, end === -1 ? undefined : end);
      if (start === -1 || !keys.includes(marker)) return unchanged;
      if (action === "refresh" && keys.includes(exec) && sameFile(icon, menuIcon)) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return unchanged;
      if (action === "refresh") return;
    }
    const contents = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Whaleshark",
      exec,
      "Icon=whaleshark",
      "Categories=Development;",
      "StartupWMClass=whaleshark",
      "Terminal=false",
      marker,
      "",
    ].join("\n");
    replace(menuIcon, (temp) => copyFileSync(icon, temp));
    replace(path, (temp) => writeFileSync(temp, contents));
  } catch {
    return "Could not write the applications menu entry or icon.";
  }
}
