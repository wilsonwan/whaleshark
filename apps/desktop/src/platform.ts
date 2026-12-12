import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { statSync } from "node:fs";
import type { Server } from "node:net";
import { win32, posix } from "node:path";
import { pipePrefix } from "./ssh/askpass-protocol.ts";

interface Operations {
  file(path: string): boolean;
  listen(server: Server, path: string): Promise<void>;
}

export const linux = {
  sshMultiplexing: true,
  paths: posix,
  child: { detached: true },
} as const;

export function platformFor(os: NodeJS.Platform, operations: Partial<Operations> = {}) {
  if (os !== "win32") return linux;
  const file =
    operations.file ??
    ((path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
  const listen =
    operations.listen ??
    (async (server, path) => {
      await once(server.listen({ path, exclusive: true }), "listening");
    });
  return {
    sshMultiplexing: false,
    paths: win32,
    child: { shell: false, windowsVerbatimArguments: false, windowsHide: true, detached: false },
    async listen(server: Server, program: string) {
      if (!/^[a-z]:[\\/].+\.exe$/i.test(program) || !file(program)) return;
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
