import { win32 } from "node:path";
import type { Socket } from "node:net";
import {
  listenWindows,
  type LocalSystem,
} from "../../../../packages/local-server/src/local-server.ts";
import { acquireLock } from "../lock.ts";

export type HostEndpoint = string | { folder: string; system: LocalSystem };

export function windowsHostFolder(dataDir: string) {
  return win32.join(dataDir, "terminal-host");
}

export async function listenHostPipe(
  dataDir: string,
  system: LocalSystem,
  accept: (socket: Socket) => void,
) {
  const folder = system.realpath(windowsHostFolder(dataDir));
  const lock = await acquireLock(undefined, folder, system);
  try {
    const listener = await listenWindows(folder, system, accept);
    return () => {
      try {
        listener.close();
      } finally {
        lock.close();
      }
    };
  } catch (error) {
    lock.close();
    throw error;
  }
}
