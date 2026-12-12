import { linux, type Platform } from "../platform";
import { homedir } from "node:os";
import { checkEntry, sshHost, type MachineEntry } from "./entry";
import { runLimited, type Spawn } from "./run-limited";

export const remoteCommand = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then exec "$d/node" "$d/lib/main.js" attach; else echo "WHALESHARK-ATTACH 1 not-installed"; fi'`;

export function forcedOptions(
  controlPath: string | undefined,
  person = false,
  client = false,
): string[] {
  const option = (setting: string) => ["-o", setting];
  return [
    ...option(person ? "BatchMode=no" : "BatchMode=yes"),
    ...option(person ? "StrictHostKeyChecking=ask" : "StrictHostKeyChecking=yes"),
    ...(person ? option("NumberOfPasswordPrompts=3") : []),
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
    ...option(client || !controlPath ? "ControlMaster=no" : "ControlMaster=yes"),
    // OpenSSH otherwise falls back to a fresh connection when the master disappears.
    ...(client ? option("ProxyCommand=false") : []),
    ...(controlPath ? option("ControlPersist=no") : []),
    ...option(`ControlPath=${controlPath?.replace(/%/g, "%%") ?? "none"}`),
    ...option("LogLevel=INFO"),
  ];
}

export type CommandResult = { ok: true; args: string[] } | { ok: false; message: string };

export function sshArguments(
  entry: MachineEntry,
  controlPath: string | undefined,
  options: {
    setup?: "direct" | "client";
    platform?: Platform;
    person?: boolean;
    home?: string;
    extraArgs?: readonly string[];
  } = {},
): CommandResult {
  const platform = options.platform ?? linux;
  const checked = checkEntry(entry, [], undefined, platform);
  if (!checked.ok) {
    return { ok: false, message: `The saved connection is not valid: ${checked.message}` };
  }
  const { host, user, port, identityFile } = checked.entry;
  const home = options.home ?? homedir();
  return {
    ok: true,
    args: [
      ...(options.extraArgs ?? []),
      ...forcedOptions(
        platform.sshMultiplexing ? controlPath : undefined,
        options.setup !== "client" && options.person,
        platform.sshMultiplexing && options.setup === "client",
      ),
      ...(port === undefined ? [] : ["-p", String(port)]),
      ...(user === undefined ? [] : ["-l", user]),
      ...(identityFile === undefined
        ? []
        : [
            "-i",
            identityFile.startsWith("~")
              ? platform.paths.join(home, identityFile.slice(2))
              : identityFile,
          ]),
      "--",
      sshHost(host),
      options.setup ? "sh -s" : remoteCommand,
    ],
  };
}

export interface Askpass {
  program: string;
  socket: string;
  token: string;
}

export function sshEnvironment(
  env: NodeJS.ProcessEnv,
  askpass?: Askpass,
  platform: Platform = linux,
): NodeJS.ProcessEnv {
  const clean = { ...env };
  for (const key of Object.keys(clean)) {
    const name = platform.sshMultiplexing ? key : key.toUpperCase();
    if (
      [
        "SSH_ASKPASS",
        "SSH_ASKPASS_REQUIRE",
        "DISPLAY",
        "SSH_ASKPASS_PROMPT",
        "WHALESHARK_ASKPASS_SOCKET",
        "WHALESHARK_ASKPASS_TOKEN",
      ].includes(name) ||
      (name === "WAYLAND_DISPLAY" && (!platform.sshMultiplexing || !askpass))
    )
      delete clean[key];
  }
  if (askpass) {
    clean.SSH_ASKPASS = askpass.program;
    clean.SSH_ASKPASS_REQUIRE = "force";
    clean.WHALESHARK_ASKPASS_SOCKET = askpass.socket;
    clean.WHALESHARK_ASKPASS_TOKEN = askpass.token;
  } else {
    clean.SSH_ASKPASS_REQUIRE = "never";
  }
  return clean;
}

export function sshSpawnOptions(
  env: NodeJS.ProcessEnv,
  askpass?: Askpass,
  platform: Platform = linux,
) {
  return {
    ...platform.child,
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    env: sshEnvironment(env, askpass, platform),
  };
}

const parentDeathLauncher = ["setpriv", "--pdeathsig", "KILL", "--"];

/**
  What to start a program through so that the kernel kills it when the app dies. `setpriv` becomes
  the program, with the same process id. Empty where `setpriv` is missing or lacks the option, as
  on macOS.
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
