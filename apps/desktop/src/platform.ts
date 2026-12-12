import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import type { Server } from "node:net";
import { win32, posix } from "node:path";
import { pipePrefix } from "./ssh/askpass-protocol.ts";

interface Operations {
  cwd: string;
  file(path: string): boolean | Promise<boolean>;
  listen(server: Server, path: string): Promise<void>;
}

export const linux = {
  sshMultiplexing: true,
  paths: posix,
  identity: /^(?:~)?\//,
  directoryMode: 0o700,
  fileMode: 0o600,
  child: { detached: true },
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
    sshMultiplexing: false,
    paths: win32,
    identity: /^(?:[a-z]:|~)[\\/]/i,
    directoryMode: undefined,
    fileMode: undefined,
    async search<T>(
      env: NodeJS.ProcessEnv,
      name: "ssh" | "tailscale",
      timeoutMs: number,
      quit: AbortSignal | undefined,
      probe: (path: string, signal: AbortSignal) => Promise<T | undefined>,
    ): Promise<T | undefined> {
      const controller = new AbortController();
      const signal = quit ? AbortSignal.any([controller.signal, quit]) : controller.signal;
      if (signal.aborted) return;
      const timeout = new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        for (const path of windowsCandidates(env, name, operations.cwd ?? process.cwd())) {
          const found = await Promise.race([file(path), timeout]);
          if (signal.aborted) return;
          if (!found) continue;
          const result = await probe(path, signal);
          if (signal.aborted || result !== undefined) return result;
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

function windowsCandidates(env: NodeJS.ProcessEnv, name: "ssh" | "tailscale", cwd: string) {
  function value(name: string) {
    const key = Object.keys(env).find((key) => key.toLowerCase() === name);
    const text = key && env[key];
    return text && text.length <= 32767 ? text : "";
  }
  const paths = new Map<string, string>();
  const fold = (path: string) =>
    win32
      .normalize(path)
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  const current = fold(cwd);
  function add(root: string, ...parts: string[]) {
    if (!/^[a-z]:[\\/]/i.test(root) || /[\p{Cc}"<>|*?:]/u.test(root.slice(2))) return;
    if (root.split(/[\\/]/).some((part) => part !== "." && part !== ".." && /[. ]$/.test(part)))
      return;
    const folder = win32.join(root, ...parts);
    if (fold(root) === current || fold(folder) === current) return;
    const path = win32.join(folder, name + ".exe");
    const key = fold(path);
    if (!paths.has(key)) paths.set(key, path);
  }
  if (name === "ssh") {
    add(value("systemroot"), "System32", "OpenSSH");
    add(value("programfiles"), "OpenSSH");
  }
  for (const entry of value("path").split(";")) {
    if (paths.size === 64) break;
    add(entry);
  }
  return paths.values();
}
