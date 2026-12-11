import { homedir } from "node:os";
import { join } from "node:path";
import { checkEntry, sshHost, type MachineEntry } from "./entry";
import { runLimited, type Spawn } from "./run-limited";

/**
  The remote command, the same for every machine: fixed text with nothing from the entry in it. It
  finds the installed server where the server's own install puts it, runs its `attach`, and says
  `not-installed` when there is none.
*/
export const remoteCommand = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then exec "$d/node" "$d/lib/main.js" attach; else echo "WHALESHARK-ATTACH 1 not-installed"; fi'`;

/** The options every link is run with, whatever the person's configuration says. */
export function forcedOptions(controlPath: string): string[] {
  const option = (setting: string) => ["-o", setting];
  return [
    ...option("BatchMode=yes"),
    ...option("StrictHostKeyChecking=yes"),
    ...option("ConnectTimeout=15"),
    ...option("ServerAliveInterval=15"),
    ...option("ServerAliveCountMax=3"),
    ...option("RequestTTY=no"),
    "-T",
    ...option("EscapeChar=none"),
    ...option("ForwardAgent=no"),
    ...option("ForwardX11=no"),
    ...option("ClearAllForwardings=yes"),
    ...option("PermitLocalCommand=no"),
    ...option("ControlMaster=yes"),
    ...option("ControlPersist=no"),
    ...option(`ControlPath=${controlPath.replace(/%/g, "%%")}`),
    ...option("LogLevel=INFO"),
  ];
}

export type CommandResult = { ok: true; args: string[] } | { ok: false; message: string };

/**
  The arguments of the `ssh` that runs a machine's link. The entry is checked again here, so a
  value that starts with `-` or holds a control character never reaches `ssh`. `extraArgs` come
  first and are for tests only.
*/
export function sshArguments(
  entry: MachineEntry,
  controlPath: string,
  options: { home?: string; extraArgs?: readonly string[] } = {},
): CommandResult {
  const checked = checkEntry(entry, []);
  if (!checked.ok) {
    return { ok: false, message: `The saved connection is not valid: ${checked.message}` };
  }
  const { host, user, port, identityFile } = checked.entry;
  const home = options.home ?? homedir();
  return {
    ok: true,
    args: [
      ...(options.extraArgs ?? []),
      ...forcedOptions(controlPath),
      ...(port === undefined ? [] : ["-p", String(port)]),
      ...(user === undefined ? [] : ["-l", user]),
      ...(identityFile === undefined
        ? []
        : ["-i", identityFile.startsWith("~/") ? join(home, identityFile.slice(2)) : identityFile]),
      "--",
      sshHost(host),
      remoteCommand,
    ],
  };
}

/**
  The environment of every `ssh` the app starts: the app's own, so `SSH_AUTH_SOCK` and `PATH`
  reach it, with no way to ask on a screen.
*/
export function sshEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = { ...env };
  delete clean.SSH_ASKPASS;
  delete clean.DISPLAY;
  clean.SSH_ASKPASS_REQUIRE = "never";
  return clean;
}

/**
  How `ssh` is started: in its own process group and session, so it has no controlling terminal
  and can never ask on the terminal the app was started from, with pipes for its three streams.
*/
export function sshSpawnOptions(env: NodeJS.ProcessEnv) {
  return {
    detached: true,
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    env: sshEnvironment(env),
  };
}

const parentDeathLauncher = ["setpriv", "--pdeathsig", "KILL", "--"];

/**
  What to start `ssh` through so that the kernel kills it when the app dies, however the app dies:
  util-linux's `setpriv`, which becomes `ssh` with the same process id. Empty where `setpriv` is
  missing or has no such option, as on macOS.
*/
export async function endsWithApp(
  env: NodeJS.ProcessEnv,
  spawn?: Spawn,
): Promise<readonly string[]> {
  const [program = "", ...args] = parentDeathLauncher;
  const run = await runLimited(program, [...args, "true"], {
    timeoutMs: 5_000,
    maxBytes: 1024,
    env,
    spawn,
  });
  return run.kind === "done" && run.exitCode === 0 ? parentDeathLauncher : [];
}
