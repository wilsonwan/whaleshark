import { linux, type Platform } from "../platform";
import { homedir } from "node:os";
import { checkEntry, sshHost, type MachineEntry } from "./entry";
import { leadArguments } from "./askpass-protocol";
import { runLimited, type Spawn } from "./run-limited";
import type { LearnedWay } from "../../../../packages/ways/src/ways";

/** Without a server it waits for the end of its input, so that a sign-in can be kept. */
export const remoteCommand = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then "$d/node" "$d/lib/main.js" attach --wait; code=$?; [ "$code" = 2 ] || exit "$code"; exec "$d/node" "$d/lib/main.js" attach; else echo "WHALESHARK-ATTACH 1 not-installed"; cat >/dev/null; fi'`;

export function forcedOptions(
  controlPath: string | undefined,
  person = false,
  client = false,
  connectSeconds = 15,
): string[] {
  const option = (setting: string) => ["-o", setting];
  return [
    ...option(person ? "BatchMode=no" : "BatchMode=yes"),
    ...option(person ? "StrictHostKeyChecking=ask" : "StrictHostKeyChecking=yes"),
    ...(person ? option("NumberOfPasswordPrompts=3") : []),
    ...option(`ConnectTimeout=${connectSeconds}`),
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

/** How a connection from the list is trusted and signed in to, instead of by the person's files. */
export interface Trust {
  /** A file with the pinned host keys, under the name `alias`. */
  knownHosts: string;
  alias: string;
  /** The app's own private key. */
  identity?: string;
}

/** A path as a value in an option of `ssh`, which reads quotes, backslashes and `%`. */
export function optionPath(path: string, platform: Platform = linux): string {
  const plain = platform.sshMultiplexing ? path : path.replaceAll("\\", "/");
  return `"${plain.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
}

/** `ssh` keeps the first value it gets for an option, so these come before every other. */
function trustOptions({ knownHosts, alias, identity }: Trust, platform: Platform): string[] {
  const settings = [
    "StrictHostKeyChecking=yes",
    `UserKnownHostsFile=${optionPath(knownHosts, platform)}`,
    "GlobalKnownHostsFile=none",
    "KnownHostsCommand=none",
    `HostKeyAlias=${alias}`,
    "CheckHostIP=no",
    "NoHostAuthenticationForLocalhost=no",
    "UpdateHostKeys=no",
    "VerifyHostKeyDNS=no",
    ...(identity === undefined
      ? []
      : [
          `IdentityFile=${optionPath(identity, platform)}`,
          "IdentitiesOnly=yes",
          "IdentityAgent=none",
        ]),
  ];
  return [
    ...(identity === undefined ? [] : ["-F", "none"]),
    ...settings.flatMap((setting) => ["-o", setting]),
  ];
}

/** Nobody is asked about a host key here: the computer in between could show any. */
function leadOptions({ program }: Askpass, platform: Platform): string[] {
  const quoted = platform.sshMultiplexing
    ? `'${program.replaceAll("'", "'\\''")}'`
    : `"${program}"`;
  const command = [quoted.replaceAll("%", "%%"), ...leadArguments].join(" ");
  return ["-o", `ProxyCommand=${command}`, "-o", "StrictHostKeyChecking=yes"];
}

/**
 * The person's configuration for the host holds, except for where it leads to: `ssh` keeps the first
 * value that it gets for an option.
 */
const wayOptions = ({ address }: LearnedWay) =>
  [`HostName=${address}`, "ProxyCommand=none", "ProxyJump=none"].flatMap((setting) => [
    "-o",
    setting,
  ]);

export type CommandResult = { ok: true; args: string[] } | { ok: false; message: string };

export function sshArguments(
  entry: MachineEntry,
  controlPath: string | undefined,
  options: {
    setup?: "direct" | "client";
    /** Goes through the control socket of an `ssh` that runs. */
    shared?: boolean;
    platform?: Platform;
    person?: boolean;
    home?: string;
    extraArgs?: readonly string[];
    trust?: Trust;
    /** Leads to the computer in place of its address. */
    lead?: Askpass;
    /** Goes to this address in place of the host. */
    way?: LearnedWay;
    /** How long the computer may take to answer at its address. */
    connectSeconds?: number;
    /** What to run there, instead of attaching to the server. */
    command?: string;
  } = {},
): CommandResult {
  const platform = options.platform ?? linux;
  const checked = checkEntry(entry, [], undefined, platform);
  if (!checked.ok) {
    return { ok: false, message: `The saved connection is not valid: ${checked.message}` };
  }
  const { host, user, identityFile } = checked.entry;
  const port = options.way?.port ?? checked.entry.port;
  const home = options.home ?? homedir();
  const isClient = options.shared || options.setup === "client";
  return {
    ok: true,
    args: [
      ...(options.way ? wayOptions(options.way) : []),
      ...(options.lead ? leadOptions(options.lead, platform) : []),
      ...(options.trust?.identity === undefined ? (options.extraArgs ?? []) : []),
      ...(options.trust ? trustOptions(options.trust, platform) : []),
      ...forcedOptions(
        platform.sshMultiplexing ? controlPath : undefined,
        !isClient && options.person,
        platform.sshMultiplexing && isClient,
        options.connectSeconds,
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
      options.command ?? (options.setup ? "sh -s" : remoteCommand),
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
  lead?: Askpass,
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
        "WHALESHARK_LEAD_SOCKET",
        "WHALESHARK_LEAD_TOKEN",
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
  if (lead) {
    clean.WHALESHARK_LEAD_SOCKET = lead.socket;
    clean.WHALESHARK_LEAD_TOKEN = lead.token;
  }
  return clean;
}

export function sshSpawnOptions(
  env: NodeJS.ProcessEnv,
  askpass?: Askpass,
  platform: Platform = linux,
  lead?: Askpass,
) {
  return {
    ...platform.child,
    stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
    env: sshEnvironment(env, askpass, platform, lead),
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
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const [program = "", ...args] = parentDeathLauncher;
  const run = await runLimited(program, [...args, "true"], {
    timeoutMs: 5_000,
    maxBytes: 1024,
    env,
    spawn,
    signal,
  });
  return run.kind === "done" && run.exitCode === 0 ? parentDeathLauncher : [];
}
