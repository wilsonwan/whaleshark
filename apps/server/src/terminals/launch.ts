import { accessSync, constants } from "node:fs";
import { createHash } from "node:crypto";
import { delimiter, join } from "node:path";
import { programBeside } from "../paths.ts";

export const hostEntryPath = programBeside(import.meta.url, "host-main");

/** The variable whose value `detached` keeps a server from starting anything under the service manager. */
export const hostModeVariable = "WHALESHARK_TERMINAL_HOST";

export type HostLaunch =
  | { kind: "detached"; command: string; args: string[] }
  | { kind: "unit"; command: string; args: string[]; unit: string };

export interface ServiceManagerContext {
  /** Whether this server may use the service manager at all. */
  serviceManager: boolean;
  env: NodeJS.ProcessEnv;
  /** The path of an executable program found on `PATH`, or undefined. */
  findProgram?: (name: string, path: string | undefined) => string | undefined;
}

export interface LaunchContext extends ServiceManagerContext {
  /** The data folder, by its real path. */
  dataDir: string;
  nodePath: string;
}

export function hostUnitName(dataDir: string): string {
  const digest = createHash("sha256").update(dataDir).digest("hex");
  return `whaleshark-terminals-${digest.slice(0, 12)}`;
}

/**
 * The `systemd-run` with which this server starts units of its own, or undefined when it must not:
 * only a server that may use the service manager, runs under it (`INVOCATION_ID` is set) and finds
 * `systemd-run` on its `PATH`, and whose `WHALESHARK_TERMINAL_HOST` is not `detached`.
 */
export function unitStarter(context: ServiceManagerContext): string | undefined {
  const { env } = context;
  if (!context.serviceManager || env[hostModeVariable] === "detached" || !env.INVOCATION_ID) {
    return undefined;
  }
  return (context.findProgram ?? findProgram)("systemd-run", env.PATH);
}

/** The host runs as a transient user unit when `unitStarter` allows it. Otherwise it is detached. */
export function hostLaunch(context: LaunchContext): HostLaunch {
  const { dataDir, nodePath } = context;
  const hostArgs = ["--disable-sigusr1", hostEntryPath, "--data", dataDir];
  const systemdRun = unitStarter(context);
  if (systemdRun === undefined) return { kind: "detached", command: nodePath, args: hostArgs };
  const unit = hostUnitName(dataDir);
  return {
    kind: "unit",
    unit,
    command: systemdRun,
    args: ["--user", "--collect", "--quiet", `--unit=${unit}`, nodePath, ...hostArgs],
  };
}

export function findProgram(name: string, path: string | undefined): string | undefined {
  for (const folder of (path ?? "").split(delimiter)) {
    if (folder === "") continue;
    const candidate = join(folder, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}
