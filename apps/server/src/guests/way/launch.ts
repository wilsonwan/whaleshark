import { folderMode } from "../../private-files.ts";
import { mkdirSync } from "node:fs";
import {
  managerProblem,
  startUnit,
  type Started,
  type UnitLimits,
  type UnitOptions,
} from "../launch.ts";

const memoryBytes = 1024 * 1024 * 1024;
const maxTasks = 64;

/** The program limits itself further, and proves it. These hold also where it has a fault. */
export const wayProperties = [
  "NoNewPrivileges=yes",
  "SystemCallArchitectures=native",
  "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK",
  "RestrictNamespaces=yes",
  "RestrictRealtime=yes",
  "RestrictSUIDSGID=yes",
  "LockPersonality=yes",
  "KeyringMode=private",
  `MemoryMax=${memoryBytes}`,
  "MemorySwapMax=0",
  "CPUQuota=200%",
  `TasksMax=${maxTasks}`,
  "LimitCORE=0",
];

export const wayLimits: UnitLimits = {
  SystemCallArchitectures: (value) => value === "native",
  RestrictAddressFamilies: (value) =>
    value.split(/\s+/).sort().join(" ") === "AF_INET AF_INET6 AF_NETLINK AF_UNIX",
  RestrictNamespaces: (value) => value === "yes",
  MemoryMax: (value) => value === String(memoryBytes),
  MemorySwapMax: (value) => value === "0",
  TasksMax: (value) => value === String(maxTasks),
};

export interface WayLauncher {
  /** Why the program cannot run on this computer, or undefined. */
  problem(): string | undefined;
  /** `folder` is the only one that it may use. It is made where it is missing. */
  start(program: string, folder: string): Omit<Started, "lock">;
}

export function wayLauncher(options: UnitOptions): WayLauncher {
  return {
    problem: () => managerProblem(options),
    start(program, folder) {
      mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
      return startUnit(options.env, {
        name: "whaleshark-guest-way",
        folder,
        properties: wayProperties,
        limits: wayLimits,
        command: [program, folder],
        cleanUp: () => {},
      });
    },
  };
}
