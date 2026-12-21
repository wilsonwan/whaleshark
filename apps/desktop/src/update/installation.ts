import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  closeSync,
  lstatSync,
  openSync,
  realpathSync,
  statfsSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs";
import { dirname, isAbsolute, join, win32 } from "node:path";
import { keyNames, releaseKind } from "../../../../scripts/release-manifest";
import { readBoundedBytes } from "../bounded-file";
import { release } from "./feed";
import { keyLimit, parseReleaseKey } from "./signature";

export function identity(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
}

export function ownedFile(path: string, uid: number) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.uid !== BigInt(uid) || stat.mode & 0o022n) throw Error();
  return stat;
}

export function linuxPath(path: string) {
  if (!isAbsolute(path) || Buffer.byteLength(path) > 4096 || /\p{Cc}/u.test(path)) throw Error();
  return path;
}

export function linuxImage(path: string, uid: number) {
  const folder = dirname(linuxPath(path));
  if (realpathSync.native(path) !== path) throw Error();
  const stat = ownedFile(path, uid);
  accessSync(path, constants.W_OK | constants.X_OK);
  const dir = lstatSync(folder, { bigint: true });
  if (
    !(stat.mode & 0o100n) ||
    stat.nlink !== 1n ||
    !dir.isDirectory() ||
    dir.uid !== BigInt(uid) ||
    dir.mode & 0o022n ||
    !(dir.mode & 0o200n)
  )
    throw Error();
  const probe = linuxPath(join(folder, "." + randomUUID()));
  const fd = openSync(probe, "wx", 0o600);
  try {
    closeSync(fd);
  } finally {
    unlinkSync(probe);
  }
  return { path, folder, uid, directory: identity(dir), original: identity(stat) };
}
export type LinuxImage = ReturnType<typeof linuxImage>;

function installedFile(path: string) {
  const file = lstatSync(path);
  return (
    file.isFile() &&
    file.nlink === 1 &&
    realpathSync.native(path).toLowerCase() === path.toLowerCase()
  );
}

export function windowsInstalled(executable: string, local: string, installed = installedFile) {
  return (
    /^[a-z]:\\/i.test(local) &&
    local.length <= 32767 &&
    executable.length <= 32767 &&
    !/\p{Cc}/u.test(executable) &&
    !/[<>:"|?*]/.test(local.slice(2)) &&
    !local.split("\\").some((part) => /[. ]$/.test(part)) &&
    win32.normalize(local) === local &&
    win32.join(local, "Programs", "Whaleshark", "Whaleshark.exe").toLowerCase() ===
      executable.toLowerCase() &&
    installed(executable)
  );
}

interface Copy {
  packaged: boolean;
  smoke: boolean;
  instance: string;
  os: string;
  arch: string;
  version: string;
  carried?: { version: string };
  resources: string;
  executable: string;
  env: NodeJS.ProcessEnv;
}

function mounted(dir: string, executable: string) {
  return join(linuxPath(dir), "whaleshark") === executable && statfsSync(dir).type === 0x65735546;
}

export function installation(copy: Copy, isMounted = mounted, installed = installedFile) {
  const { packaged, smoke, instance, os, arch, version, carried, resources, env, executable } =
    copy;
  if (
    !packaged ||
    smoke ||
    instance !== "default" ||
    arch !== "x64" ||
    !release(version) ||
    carried?.version !== version
  )
    return;
  try {
    const kind = releaseKind(version);
    const path = join(resources, keyNames[kind]);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) return;
    const key = readBoundedBytes(path, keyLimit).toString();
    parseReleaseKey(key, kind);
    if (os === "win32") {
      const local = env.LOCALAPPDATA ?? "";
      const entry = win32.join(local, "Programs", "Whaleshark", "Whaleshark.exe");
      const candidate = win32.join(
        win32.dirname(entry),
        "update-" + version,
        version,
        "Whaleshark.exe",
      );
      if (
        windowsInstalled(entry, local, installed) &&
        (entry.toLowerCase() === executable.toLowerCase() ||
          (candidate.length <= 32767 &&
            candidate.toLowerCase() === executable.toLowerCase() &&
            installed(executable)))
      )
        return { platform: "windows" as const, key, version };
    }
    if (os === "linux" && env.APPIMAGE && env.APPDIR && isMounted(env.APPDIR, executable)) {
      const image = linuxImage(env.APPIMAGE, process.getuid!());
      return { platform: "linux" as const, image, key, version };
    }
  } catch {
    return;
  }
  return;
}
