import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import type { Server } from "node:net";
import { win32, posix } from "node:path";
import { windowsIdentityPath } from "../../../packages/ssh-identity/windows";
import { pipePrefix } from "./ssh/askpass-protocol.ts";
import { linuxChild, runLimited, type Spawn } from "./ssh/run-limited";

interface Operations {
  localDrives(signal: AbortSignal): ReadonlySet<string> | Promise<ReadonlySet<string>>;
  cwd: string;
  file(path: string): boolean | Promise<boolean>;
  listen(server: Server, path: string): Promise<void>;
}

export const linux = {
  name: "linux",
  localServer: true,
  appUserModelId: undefined,
  sshMultiplexing: true,
  paths: posix,
  isIdentityPath: (path: string) => /^(?:~)?\//.test(path),
  directoryMode: 0o700,
  fileMode: 0o600,
  child: linuxChild,
} as const;

export function platformFor(os: NodeJS.Platform, operations: Partial<Operations> = {}) {
  if (os !== "win32") return linux;
  const file =
    operations.file ??
    ((path: string) =>
      stat(path).then(
        (s) => s.isFile(),
        () => false,
      ));
  const listen =
    operations.listen ??
    (async (server, path) => {
      await once(server.listen({ path, exclusive: true }), "listening");
    });
  return {
    name: "windows",
    localServer: false,
    appUserModelId: "dev.whaleshark.app",
    sshMultiplexing: false,
    paths: win32,
    isIdentityPath: windowsIdentityPath,
    directoryMode: undefined,
    fileMode: undefined,
    async localInstall(path: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
      const drives = await (operations.localDrives?.(signal) ??
        localDriveLetters(this, env, signal, 5000));
      return drives?.has(path[0].toUpperCase()) === true;
    },
    async search<T>(
      env: NodeJS.ProcessEnv,
      name: "ssh" | "tailscale",
      timeoutMs: number,
      quit: AbortSignal | undefined,
      probe: (path: string, signal: AbortSignal) => Promise<T | undefined>,
      spawn?: Spawn,
    ): Promise<T | { kind: "timeout" } | undefined> {
      const controller = new AbortController();
      const signal = quit ? AbortSignal.any([controller.signal, quit]) : controller.signal;
      if (signal.aborted) return;
      const timeout = new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      const interrupted = () =>
        controller.signal.aborted ? { kind: "timeout" as const } : undefined;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const drives = await Promise.race([
          operations.localDrives
            ? operations.localDrives(signal)
            : localDriveLetters(this, env, signal, timeoutMs, spawn),
          timeout,
        ]);
        if (!drives || signal.aborted) return interrupted();
        for (const path of windowsCandidates(env, name, operations.cwd ?? process.cwd(), drives)) {
          const found = await Promise.race([file(path), timeout]);
          if (signal.aborted) return interrupted();
          if (!found) continue;
          const result = await probe(path, signal);
          if (signal.aborted) return interrupted();
          if (result !== undefined) return result;
        }
      } finally {
        clearTimeout(timer);
      }
    },
    child: { shell: false, windowsVerbatimArguments: false, windowsHide: true, detached: false },
    async listen(server: Server, program: string) {
      if (!/^[a-z]:[\\/].+\.exe$/i.test(program) || !(await file(program))) return;
      for (let retry = 0; retry <= 3; retry++) {
        const socket = pipePrefix + randomBytes(16).toString("hex");
        try {
          await listen(server, socket);
          return { program, socket };
        } catch (error) {
          if (!["EADDRINUSE", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""))
            throw error;
        }
      }
    },
  } as const;
}

export type Platform = ReturnType<typeof platformFor>;

function value(env: NodeJS.ProcessEnv, name: string) {
  const key = Object.keys(env).find((key) => key.toLowerCase() === name);
  const text = key && env[key];
  return text && text.length <= 32767 ? text : "";
}

/** The full path of a program that comes with Windows, so nothing on `PATH` can take its place. */
export function windowsProgram(env: NodeJS.ProcessEnv, ...parts: string[]) {
  const root = value(env, "systemroot") || value(env, "windir");
  if (!/^[a-z]:[\\/]/i.test(root) || /[\p{Cc}"<>|*?:]/u.test(root.slice(2))) return;
  return win32.join(root, "System32", ...parts);
}

async function localDriveLetters(
  platform: Platform,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  timeoutMs: number,
  spawn?: Spawn,
) {
  const program = windowsProgram(env, "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!program) return;
  const query =
    "foreach ($d in [IO.DriveInfo]::GetDrives()) { [Console]::WriteLine($d.Name[0].ToString() + ' ' + $d.DriveType) }";
  const run = await runLimited(
    program,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", query],
    { env, platform, signal, spawn, timeoutMs, maxBytes: 1024, requireCompleteOutput: true },
  );
  if (run.kind !== "done" || run.exitCode !== 0) return;
  const drives = new Set<string>();
  for (const line of run.output.trimEnd().split(/\r?\n/)) {
    const item = /^([A-Z]) (Fixed|Removable|CDRom|Ram|Network|NoRootDirectory|Unknown)$/.exec(line);
    if (!item) return;
    if (["Fixed", "Removable", "CDRom", "Ram"].includes(item[2])) drives.add(item[1]);
  }
  return drives;
}

function windowsCandidates(
  env: NodeJS.ProcessEnv,
  name: "ssh" | "tailscale",
  cwd: string,
  drives: ReadonlySet<string>,
) {
  const paths = new Map<string, string>();
  const fold = (path: string) =>
    win32
      .normalize(path)
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  const current = fold(cwd);
  function add(root: string, ...parts: string[]) {
    if (!/^[a-z]:[\\/]/i.test(root) || /[\p{Cc}"<>|*?:]/u.test(root.slice(2))) return;
    if (!drives.has(root[0].toUpperCase())) return;
    if (root.split(/[\\/]/).some((part) => part !== "." && part !== ".." && /[. ]$/.test(part)))
      return;
    const folder = win32.join(root, ...parts);
    if (fold(root) === current || fold(folder) === current) return;
    const path = win32.join(folder, name + ".exe");
    const key = fold(path);
    if (!paths.has(key)) paths.set(key, path);
  }
  if (name === "ssh") {
    add(value(env, "systemroot"), "System32", "OpenSSH");
    add(value(env, "programfiles"), "OpenSSH");
  }
  for (const entry of value(env, "path").split(";")) {
    if (paths.size === 64) break;
    add(entry);
  }
  return paths.values();
}
