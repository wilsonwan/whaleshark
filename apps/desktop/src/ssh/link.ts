import { linux, type Platform } from "../platform";
import { spawn as nodeSpawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { ServerConnection, sshBackoff, type Backoff, type OpenBrowser } from "../server-connection";
import type { AskpassServer } from "./askpass-server";
import { noAnswerMessage, sshCarrier } from "./carrier";
import type { HubWays } from "./hub-ways";
import { endsWithApp, sshEnvironment } from "./command";
import { checkStep, configTarget } from "./check";
import { findWay, type FindWay } from "./join";
import { keyLine } from "./key-line";
import { knownKeys, sameHostKey, type KnownKeys } from "./known-keys";
import type { OwnSshFiles } from "./own-files";
import { reachedMachine, shownKeys } from "./reached";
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
import type { DrawVisual } from "../page-drawing";
import type { Spawn } from "./run-limited";
import { tailnetHint } from "./tailnet";
import { leadsElsewhere, type AcceptsWay } from "../../../../packages/ways/src/ways";

export interface SshLinkOptions {
  platform?: Platform;
  app: { name: string; version: string };
  env: NodeJS.ProcessEnv;
  instance?: string;
  prompts?: AskpassServer;
  log: (line: string) => void;
  random?: () => number;
  drawVisual?: DrawVisual;
  openBrowser?: OpenBrowser;
  nextConnection?: () => number;
  /** Tests only, such as `-F <config>`. */
  extraArgs?: readonly string[];
  spawn?: Spawn;
  home?: string;
  backoff?: Backoff;
  /** Without them, no connection from the list can be made. */
  files?: OwnSshFiles;
  hubWays?: HubWays;
  /** Whether an address that a server told may be used. */
  acceptsWay?: AcceptsWay;
}

export interface SshLinks {
  gate: OpenSshGate;
  folder: string;
  close(): void;
  commands: WeakMap<ServerConnection, ReturnType<typeof sshCarrier>["setup"]>;
  connect: RegistryOptions["connect"];
  describe: RegistryOptions["describe"];
  reached: RegistryOptions["reached"];
  check: RegistryOptions["check"];
  findWay: FindWay;
  acceptsWay: AcceptsWay;
  typedWay: NonNullable<RegistryOptions["typedWay"]>;
  knownKeys: KnownKeys;
  keyLine: NonNullable<RegistryOptions["keyLine"]>;
  target: NonNullable<RegistryOptions["target"]>;
}

export function sshLinks(options: SshLinkOptions): SshLinks {
  const spawn = options.spawn ?? nodeSpawn;
  const platform = options.platform ?? linux;
  const env = sshEnvironment(options.env, undefined, platform);
  const uid = process.getuid?.() ?? 0;
  const queries = new AbortController();
  const gate = new OpenSshGate(env, spawn, platform, queries.signal);
  const folder = platform.sshMultiplexing
    ? privateFolderPath({
        env: options.env,
        uid,
        tmpdir: tmpdir(),
        instance: options.instance ?? "app",
      })
    : "";
  const control = (id: string): ControlPathResult => {
    const made = ensurePrivateFolder(folder, uid);
    return made.ok ? controlPathFor(folder, id) : made;
  };
  const launcher = platform.sshMultiplexing
    ? endsWithApp(env, spawn, queries.signal)
    : Promise.resolve([]);
  const tailnet = {
    platform,
    signal: queries.signal,
    gate: platform.sshMultiplexing ? undefined : gate,
    env,
    extraArgs: options.extraArgs,
    spawn,
  };
  const known: KnownKeys = (target) => knownKeys(target, { ...tailnet, gate });
  const target = configTarget({ ...tailnet, gate });
  const { files, acceptsWay = (way) => leadsElsewhere(way, networkInterfaces()) } = options;
  const commands: SshLinks["commands"] = new WeakMap();
  return {
    commands,
    close: () => queries.abort(),
    gate,
    folder,
    connect: ({ id, socket, entry }) => {
      const openCarrier = sshCarrier({
        platform,
        entry,
        prompts: options.prompts,
        openssh: () => gate.current(),
        control,
        hint: (target: MachineEntry) => tailnetHint(target, tailnet),
        spawn,
        launcher: () => launcher,
        env: options.env,
        extraArgs: options.extraArgs,
        home: options.home ?? homedir(),
        log: options.log,
        knownKeys: known,
        hubWays: options.hubWays,
        trust: files && ((entry) => files.trust(entry)),
        trustWays: files && ((entry) => files.trustWays(entry)),
        acceptsWay,
      });
      const connection = new ServerConnection({
        openCarrier,
        forgetSignIn: openCarrier.forgetSignIn,
        portForwardStreams: !platform.sshMultiplexing || entry().ownKey === true,
        socket,
        machine: id,
        backoff: options.backoff ?? sshBackoff,
        app: options.app,
        log: options.log,
        random: options.random,
        drawVisual: options.drawVisual,
        openBrowser: options.openBrowser,
        nextConnection: options.nextConnection,
        noHelloMessage: () => noAnswerMessage(entry().name),
      });
      commands.set(connection, openCarrier.setup);
      return connection;
    },
    describe: (entry) => describeMachine(entry, tailnet),
    reached: (entry) => reachedMachine(entry, { ...tailnet, gate }),
    knownKeys: known,
    keyLine: (entry) => keyLine(entry, { ...tailnet, gate }, options.home),
    target,
    acceptsWay,
    typedWay: async (entry) => {
      const where = await target(entry);
      if (typeof where === "string") return undefined;
      const { hostname, port, proxy } = where;
      const found = proxy ? undefined : await lookup(hostname).catch(() => undefined);
      return { address: found?.address ?? hostname, port, isDirect: !proxy };
    },
    findWay: (listed, keys) =>
      findWay(listed, keys, {
        platform,
        files: options.files,
        openssh: () => gate.current(),
        env,
        spawn: options.spawn,
        extraArgs: options.extraArgs,
        home: options.home ?? homedir(),
        signal: queries.signal,
        hubWays: options.hubWays,
      }),
    check: (entry, step) =>
      checkStep(entry, step, {
        openssh: () => gate.refresh(),
        target,
        ways: (entry.ways ?? []).filter(acceptsWay),
        answers: async ({ address, port }) => {
          const [shown, accepted] = await Promise.all([
            shownKeys({ hostname: address, port }, { ...tailnet, gate }),
            entry.hostKeys ?? known(entry),
          ]);
          return shown.some((key) => accepted.some((one) => sameHostKey(one, key)));
        },
      }),
  };
}
