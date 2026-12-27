import { compareVersions, parseVersion } from "@whaleshark/protocol";
import {
  maxVersionBytes,
  programDir,
  type ServerRelease,
  type BundleArch,
} from "@whaleshark/server-release";
import {
  parseRunningUpdate,
  parseUpdateResult,
  type RunningUpdate,
  type UpdateResult,
} from "@whaleshark/server-release/update-state";
import { opendirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { SetupError, type Local, type Result } from "./run";
import type { ConnectionState } from "../server-state";

export const noRelease = "This build of the app carries no server release.";
export const outdatedBuild = "This build is too old to install a server. Update Whaleshark first.";
const malformed = "Could not read the computer's setup information.";
interface Versions {
  current: string | null;
  versions: string[];
}
export interface Facts extends Versions {
  os: string;
  arch: string;
  libc: string;
  systemd: boolean;
  linger: "yes" | "no" | "unknown";
  fetch: "curl" | "wget" | "none";
  packages: PackageManager | "none";
  tools: string[];
  free: number;
  /** Something there runs the server as a service, or did. */
  service: boolean;
  incomplete?: boolean;
  /** The update that the computer has taken over and not finished. */
  update: RunningUpdate | null;
  result: UpdateResult | null;
}
export interface Report extends Versions {
  previous?: string;
  version?: string;
  size?: number;
  unsupported?: string;
  missing?: string;
  /** What the app itself installs there before the server. */
  adds?: string[];
  system?: Facts;
}

export function version(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) <= maxVersionBytes &&
    !!parseVersion(value)
  );
}

export function compare(a: string, b: string) {
  return compareVersions(parseVersion(a)!, parseVersion(b)!);
}

export function localVersions(local: Local): Versions {
  const dir = programDir(local);
  let current: string | null = null;
  const versions: string[] = [];
  try {
    current = readlinkSync(join(dir, "current"));
    if (!version(current)) throw new SetupError(malformed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new SetupError(malformed);
  }
  try {
    const folder = opendirSync(dir);
    try {
      while (versions.length < 8) {
        const item = folder.readSync();
        if (!item) break;
        if (item.isDirectory() && version(item.name)) versions.push(item.name);
      }
    } finally {
      folder.closeSync();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new SetupError(malformed);
  }
  return { current, versions };
}

export function parseProbe({ output, code }: Result): Facts {
  if (code) throw output.failure(code, "Could not check the computer.");
  const fields = new Map<string, string>();
  const versions: string[] = [];
  if (output.truncated || !output.text.endsWith("\n")) throw new SetupError(malformed);
  for (const line of output.stdout.toString().slice(0, -1).split("\n")) {
    const at = line.indexOf("=");
    if (at < 1) throw new SetupError(malformed);
    const key = line.slice(0, at),
      value = line.slice(at + 1);
    if (key === "versions") {
      if (versions.length >= 8 || !version(value)) throw new SetupError(malformed);
      versions.push(value);
      continue;
    }
    if (
      ![
        "os",
        "arch",
        "libc",
        "systemd",
        "linger",
        "fetch",
        "packages",
        "tools",
        "free",
        "current",
        "service",
        "incomplete",
        "update",
        "result",
      ].includes(key) ||
      fields.has(key) ||
      (key !== "update" &&
        key !== "result" &&
        (Buffer.byteLength(value) > 256 || /[\p{Cc}\uFFFD]/u.test(value)))
    )
      throw new SetupError(malformed);
    fields.set(key, value);
  }
  function read(key: string) {
    const value = fields.get(key);
    if (!value) throw new SetupError(malformed);
    return value;
  }
  const os = read("os"),
    arch = read("arch"),
    libc = read("libc"),
    systemd = read("systemd"),
    linger = read("linger"),
    fetch = read("fetch"),
    packages = read("packages"),
    current = read("current"),
    service = read("service"),
    free = read("free"),
    update = fields.get("update"),
    result = fields.get("result");
  const tools = fields.get("tools")?.split(" ").filter(Boolean);
  if (
    (current !== "none" && !version(current)) ||
    (systemd !== "yes" && systemd !== "no") ||
    (fields.has("incomplete") && (fields.get("incomplete") !== "yes" || current === "none")) ||
    (service !== "yes" && service !== "no") ||
    (linger !== "yes" && linger !== "no" && linger !== "unknown") ||
    (fetch !== "curl" && fetch !== "wget" && fetch !== "none") ||
    (packages !== "none" && !isPackageManager(packages)) ||
    update === undefined ||
    result === undefined ||
    !tools ||
    tools.length > 3 ||
    tools.some((tool) => !["tar", "gzip", "sha256sum"].includes(tool)) ||
    !/^\d+$/.test(free) ||
    !Number.isSafeInteger(Number(free))
  )
    throw new SetupError(malformed);
  return {
    os,
    arch,
    libc,
    systemd: systemd === "yes",
    linger,
    fetch,
    packages,
    tools,
    current: current === "none" ? null : current,
    versions,
    free: Number(free),
    service: service === "yes",
    ...(fields.has("incomplete") && { incomplete: true }),
    update: parseRunningUpdate(update),
    result: parseUpdateResult(result),
  };
}

export function mayGiveWayTo(update: RunningUpdate, carried: string) {
  return update.by === "itself" && update.state === "wait" && compare(update.version, carried) < 0;
}

/** Cancelling an update also holds back older versions carried by other apps. */
export function mayUpdateByItself({ update, result }: Facts, carried: string) {
  if (update && !mayGiveWayTo(update, carried)) return false;
  if (!result || result.outcome === "done") return true;
  const order = compare(carried, result.version);
  return result.outcome === "cancelled" ? order > 0 : order !== 0;
}

export function cpu(arch: string): BundleArch | undefined {
  if (arch === "x86_64") return "x64";
  if (arch === "aarch64" || arch === "arm64") return "arm64";
}

function unsupported(name: string, f: Facts) {
  if (f.os !== "Linux") return `${name} runs ${f.os}. The server runs on Linux.`;
  if (!cpu(f.arch)) return `${name} runs on ${f.arch}; the server runs on x64 and arm64.`;
  const match = /^glibc (\d+)\.(\d+)(?:\.\d+)?$/.exec(f.libc);
  if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 28))
    return `${name} has ${f.libc}. The server needs glibc 2.28 or newer.`;
  if (!f.systemd)
    return `${name} has no systemd user service manager. The server needs one to keep running.`;
}

export function report(local: Versions, carried?: string): Report {
  const { current, versions } = local;
  const previous = current
    ? versions
        .filter((v) => compare(v, current) < 0)
        .sort(compare)
        .at(-1)
    : undefined;
  return { current, versions, previous, version: carried };
}

const installCommands = {
  apt: "sudo apt install",
  dnf: "sudo dnf install",
  zypper: "sudo zypper install",
  pacman: "sudo pacman -S",
};
export type PackageManager = keyof typeof installCommands;
const isPackageManager = (name: string): name is PackageManager =>
  Object.hasOwn(installCommands, name);

function missingTools(f: Facts) {
  const tools: string[] = [];
  const packages: string[] = [];
  if (f.fetch === "none") {
    tools.push("curl or wget");
    packages.push("curl", "ca-certificates");
  }
  for (const tool of ["sha256sum", "tar", "gzip"]) {
    if (f.tools.includes(tool)) continue;
    tools.push(tool);
    packages.push(tool === "sha256sum" ? "coreutils" : tool);
  }
  return { tools, packages };
}

function missingText(name: string, f: Facts): string | undefined {
  const { tools, packages } = missingTools(f);
  if (tools.length === 0) return;
  const needs = `${name} needs ${tools.join(", ")}.`;
  return f.packages === "none"
    ? `${needs} Install that on it, then check again.`
    : `${needs} Run this in a terminal on it, then check again: ${installCommands[f.packages]} ${packages.join(" ")}`;
}

/** The report of a computer on which the app may act as the administrator. */
export function ownReport(name: string, f: Facts, release?: ServerRelease): Report {
  const report = remoteReport(name, f, release);
  const { packages } = missingTools(f);
  if (f.packages === "none" || packages.length === 0) return report;
  const { missing: _asksThePerson, ...rest } = report;
  return { ...rest, adds: packages };
}

export function remoteReport(name: string, f: Facts, release?: ServerRelease): Report {
  const arch = cpu(f.arch);
  return {
    ...report(f, release?.version),
    size: arch ? release?.files[`linux-${arch}`].size : undefined,
    system: f,
    unsupported: unsupported(name, f),
    missing: missingText(name, f),
  };
}

export function tooOld(state: ConnectionState) {
  return (
    (state.state === "incompatible" && state.serverProtocol < state.appProtocol) ||
    (state.state === "not-installed" && state.reason === "old")
  );
}

export function canRepair(info: Report, state: ConnectionState, replace = false) {
  if (!info.system) return false;
  const mayReplace = state.machine === "local" || replace || !info.system.service;
  if (info.current !== info.version)
    return (
      state.state === "not-running" &&
      mayReplace &&
      !info.system.incomplete &&
      version(info.current) &&
      version(info.version) &&
      compare(info.current, info.version) < 0
    );
  if (state.state === "unavailable") return replace || !!info.system.incomplete;
  const stopped =
    state.state === "not-running" ||
    (state.state === "not-installed" && state.reason === "missing");
  return stopped && (mayReplace || !!info.system.incomplete);
}

export function checkChange(
  info: Report,
  state: ConnectionState,
  update: boolean,
  replace = false,
) {
  if (info.unsupported || info.missing || !info.version)
    throw new SetupError(info.unsupported ?? info.missing ?? noRelease);
  const running =
    state.state === "connected" || state.state === "incompatible"
      ? state.server.version
      : undefined;
  const installed = info.system ? info.current : (running ?? info.current);
  const newer = [info.current, running].some((v) => version(v) && compare(v, info.version!) > 0);
  if (newer || (state.state === "incompatible" && !tooOld(state)))
    throw new SetupError(
      tooOld(state)
        ? "This app has no newer server for it. Update this app."
        : "The server is newer than this app. Update this app.",
    );
  const older =
    tooOld(state) ||
    (installed === info.version && version(running) && compare(running, info.version) < 0) ||
    (version(installed) && compare(installed, info.version) < 0);
  if (update ? !older : (!!installed && !canRepair(info, state, replace)) || tooOld(state))
    throw new SetupError("The installed server changed. Check again.");
}
