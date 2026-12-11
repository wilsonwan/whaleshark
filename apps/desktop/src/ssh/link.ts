import { spawn as nodeSpawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { ServerConnection, sshBackoff } from "../server-connection";
import { sshCarrier } from "./carrier";
import { endsWithApp, sshEnvironment } from "./command";
import { describeMachine } from "./describe";
import type { MachineEntry } from "./entry";
import type { RegistryOptions } from "./machines";
import { OpenSshGate } from "./openssh";
import {
  controlPathFor,
  ensurePrivateFolder,
  privateFolderPath,
  type ControlPathResult,
} from "./private-folder";
import type { Spawn } from "./run-limited";
import { tailnetHint } from "./tailnet";

export interface SshLinkOptions {
  app: { name: string; version: string };
  /** The environment the app was started with. */
  env: NodeJS.ProcessEnv;
  /** `app` for the default instance, else the instance's id. */
  instance?: string;
  log: (line: string) => void;
  random?: () => number;
  /** See `ServerConnectionOptions.nextConnection`. */
  nextConnection?: () => number;
  /** Tests only: `-F <config>` and the like, put before the forced options of every `ssh` run. */
  extraArgs?: readonly string[];
  spawn?: Spawn;
  home?: string;
  uid?: number;
  tmpdir?: string;
}

export interface SshLinks {
  gate: OpenSshGate;
  connect: RegistryOptions["connect"];
  describe: RegistryOptions["describe"];
}

/** What the registry needs to make a connection per machine, all run through the system `ssh`. */
export function sshLinks(options: SshLinkOptions): SshLinks {
  const spawn = options.spawn ?? nodeSpawn;
  const env = sshEnvironment(options.env);
  const uid = options.uid ?? process.getuid?.() ?? 0;
  const gate = new OpenSshGate(env, spawn);
  const control = (id: string): ControlPathResult => {
    const folder = privateFolderPath({
      env: options.env,
      uid,
      tmpdir: options.tmpdir ?? tmpdir(),
      instance: options.instance ?? "app",
    });
    const made = ensurePrivateFolder(folder, uid);
    return made.ok ? controlPathFor(folder, id) : made;
  };
  const launcher = endsWithApp(env, spawn);
  const tailnet = { env, extraArgs: options.extraArgs, spawn };
  return {
    gate,
    connect: ({ id, socket, entry }) =>
      new ServerConnection({
        openCarrier: sshCarrier({
          entry,
          openssh: () => gate.current(),
          control,
          hint: (target: MachineEntry) => tailnetHint(target, tailnet),
          spawn,
          launcher: () => launcher,
          env: options.env,
          extraArgs: options.extraArgs,
          home: options.home ?? homedir(),
          log: options.log,
        }),
        socket,
        machine: id,
        backoff: sshBackoff,
        app: options.app,
        log: options.log,
        random: options.random,
        nextConnection: options.nextConnection,
      }),
    describe: (entry) => describeMachine(entry, tailnet),
  };
}
