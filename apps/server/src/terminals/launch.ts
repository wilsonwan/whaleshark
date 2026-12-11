import { accessSync, constants } from "node:fs";
import { createHash } from "node:crypto";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

export const hostEntryPath = fileURLToPath(new URL("./host-main.ts", import.meta.url));

/** The variable that keeps a server from starting its terminal host under the service manager. */
export const hostModeVariable = "WHALESHARK_TERMINAL_HOST";

/** How the server starts a terminal host: a command, and whether it runs as a user unit. */
export type HostLaunch =
  | { kind: "detached"; command: string; args: string[] }
  | { kind: "unit"; command: string; args: string[]; unit: string };

export interface LaunchContext {
  /** Whether this server may use the service manager at all. Only the production entry sets it. */
  serviceManager: boolean;
  env: NodeJS.ProcessEnv;
  /** The data folder, by its real path. */
  dataDir: string;
  nodePath: string;
  /** The path of an executable program found on `PATH`, or undefined. */
  findProgram?: (name: string, path: string | undefined) => string | undefined;
}

/** The transient unit of a data folder's terminal host. */
export function hostUnitName(dataDir: string): string {
  const digest = createHash("sha256").update(dataDir).digest("hex");
  return `whaleshark-terminals-${digest.slice(0, 12)}`;
}

/**
 * Chooses how to start the host. It runs as a transient user unit only for a server that may use
 * the service manager, runs under it (`INVOCATION_ID` is set) and finds `systemd-run` on its
 * `PATH`, and whose `WHALESHARK_TERMINAL_HOST` is not `detached`. Otherwise it is detached.
 */
export function hostLaunch(context: LaunchContext): HostLaunch {
  const { env, dataDir, nodePath } = context;
  const hostArgs = ["--disable-sigusr1", hostEntryPath, "--data", dataDir];
  const detached: HostLaunch = { kind: "detached", command: nodePath, args: hostArgs };
  if (!context.serviceManager || env[hostModeVariable] === "detached" || !env.INVOCATION_ID) {
    return detached;
  }
  const systemdRun = (context.findProgram ?? findProgram)("systemd-run", env.PATH);
  if (systemdRun === undefined) return detached;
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
      // Not here.
    }
  }
  return undefined;
}
