import type { ListedComputer } from "@whaleshark/protocol";
import type { Platform } from "../platform";
import { tcpConnect } from "./check";
import { sshArguments, sshEnvironment, type Askpass } from "./command";
import { connectionName, entryHost, newMachineId, type MachineEntry } from "./entry";
import type { HubWays } from "./hub-ways";
import { classifyFailure, sshFailedExit } from "./failure";
import type { OpenSshCheck } from "./openssh";
import type { OwnSshFiles } from "./own-files";
import { runLimited, type Spawn } from "./run-limited";

const answerLimitMs = 5_000;
const tryLimitMs = 20_000;
const tryMaxBytes = 64 * 1024;
/** What the forced command of a key that was removed exits with. */
const removedExit = 77;

/** Which keys may be tried: the person's with their configuration, and the app's own. */
export type Keys = readonly ("person" | "own")[];

export type Way =
  | { state: "access"; host: string; port: number; own: boolean }
  | { state: "no-access"; host: string; port: number }
  | { state: "other-key" }
  | { state: "unreachable"; message?: string };

export type FindWay = (listed: ListedComputer, keys: Keys) => Promise<Way>;

export interface JoinDeps {
  platform: Platform;
  files?: OwnSshFiles;
  openssh: () => Promise<OpenSshCheck>;
  env: NodeJS.ProcessEnv;
  spawn?: Spawn;
  extraArgs?: readonly string[];
  home: string;
  signal?: AbortSignal;
  connect?: typeof tcpConnect;
  hubWays?: Pick<HubWays, "leadsTo" | "open">;
}

/**
 * Tries the addresses that answer, best first, with each of the keys and without a question to the
 * person. Behind an address of another network there can be another computer, so it goes on after
 * one that shows other host keys. When none answers, the hub can lead to the computer.
 */
export async function findWay(listed: ListedComputer, keys: Keys, deps: JoinDeps): Promise<Way> {
  const { files, platform } = deps;
  const ssh = await deps.openssh();
  if (!ssh.ok) return { state: "unreachable", message: ssh.message };
  if (!files || !listed.hostKeys.length) return { state: "unreachable" };
  const answers = await Promise.all(
    listed.addresses.map(({ address, port }) =>
      (deps.connect ?? tcpConnect)(address, port, answerLimitMs),
    ),
  );
  const open = listed.addresses.filter((_, index) => answers[index] === "open");
  const [first] = listed.addresses;
  const isThroughHub = !open.length && !!first && deps.hubWays?.leadsTo(listed.id) === true;
  let found: Way = { state: "unreachable" };
  for (const { address, port } of isThroughHub ? [first] : open) {
    const host = entryHost(address);
    for (const kind of keys) {
      const entry = joinedEntry(newMachineId(), listed, { host, port, own: kind === "own" });
      const lead = isThroughHub ? deps.hubWays?.open(listed.id) : undefined;
      if (isThroughHub && !lead) return found;
      const command = sshArguments(entry, undefined, {
        lead: lead?.askpass,
        platform,
        home: deps.home,
        extraArgs: deps.extraArgs,
        trust: files.trust(entry),
        command: "true",
      });
      const result = command.ok
        ? await tryOnce(ssh.program ?? "ssh", command.args, entry, deps, lead?.askpass)
        : "unreachable";
      lead?.end();
      files.forget(entry.id);
      if (result === "access") return { state: "access", host, port, own: kind === "own" };
      if (result === "no-access") found = { state: "no-access", host, port };
      else if (found.state !== "no-access")
        found = result === "other-key" ? { state: "other-key" } : { state: "unreachable" };
      if (result !== "no-access") break;
    }
    if (found.state === "no-access") return found;
  }
  return found;
}

async function tryOnce(
  program: string,
  args: readonly string[],
  entry: MachineEntry,
  { env, platform, spawn, signal }: JoinDeps,
  lead: Askpass | undefined,
): Promise<"access" | "no-access" | "other-key" | "unreachable"> {
  const run = await runLimited(program, args, {
    timeoutMs: tryLimitMs,
    maxBytes: tryMaxBytes,
    env: sshEnvironment(env, undefined, platform, lead),
    platform,
    spawn,
    signal,
  });
  if (run.kind !== "done") return "unreachable";
  if (run.exitCode === removedExit) return "no-access";
  if (run.exitCode !== null && run.exitCode !== sshFailedExit) return "access";
  const { classification } = classifyFailure(run.output, run.exitCode, entry.host, entry.name);
  if (classification === "auth") return "no-access";
  return classification === "host-key-changed" ? "other-key" : "unreachable";
}

export function joinedEntry(
  id: string,
  listed: ListedComputer,
  { host, port, own }: { host: string; port: number; own: boolean },
): MachineEntry {
  return {
    id,
    name: connectionName(listed.name),
    host,
    port,
    user: listed.user,
    connectAtStart: true,
    serverId: listed.id,
    hostKeys: listed.hostKeys,
    ...(own && { ownKey: true }),
  };
}
