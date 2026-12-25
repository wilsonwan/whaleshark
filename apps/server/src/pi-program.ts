import { thinkingLevelIdSchema } from "@whaleshark/protocol";
import { modelParts } from "./pi-models.ts";
import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { AgentCheck, AdapterOpenOptions, CheckOptions } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { findProgram, pathFolders } from "./agent-program.ts";
import {
  compareVersions,
  formatVersion,
  minimumVersions,
  readProgramVersion,
  readExitCode,
} from "./agent-versions.ts";
import type { SessionClock } from "./timeline.ts";

export interface PiProgram {
  command: string;
  args: readonly string[];
}

function home(env: AgentEnvironment) {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
}

export function installedPi(env: AgentEnvironment): PiProgram | undefined {
  const command = findProgram("pi", [
    ...pathFolders(env.PATH),
    join(home(env), ".local/bin"),
    join(home(env), ".pi/agent/bin"),
  ]);
  return command ? { command, args: [] } : undefined;
}

export function piFolder(env: AgentEnvironment): string {
  const folder = env.PI_CODING_AGENT_DIR;
  if (!folder) return join(home(env), ".pi/agent");
  return folder.startsWith("~/") ? join(home(env), folder.slice(2)) : resolve(home(env), folder);
}

export function piEnvironment(env: AgentEnvironment): AgentEnvironment {
  const folder = env.PI_CODING_AGENT_DIR;
  if (!folder || isAbsolute(folder)) return env;
  return { ...env, PI_CODING_AGENT_DIR: piFolder(env) };
}

const checkTimeoutMs = 9000;
const settingsLimit = 1024 * 1024;

function setting(env: AgentEnvironment, key: "sessionDir" | "defaultProvider"): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(join(piFolder(env), "settings.json"), constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > settingsLimit) return;
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const read = readSync(fd, buffer, size, buffer.length - size, null);
      if (!read) break;
      size += read;
    }
    if (size !== stat.size) return;
    const settings: unknown = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(buffer.subarray(0, size)),
    );
    if (!settings || typeof settings !== "object") return;
    const value = (settings as Record<string, unknown>)[key];
    if (typeof value === "string" && value && !value.includes("\0")) return value;
  } catch {
    return;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function piSessionFolder(env: AgentEnvironment) {
  return (
    env.PI_CODING_AGENT_SESSION_DIR || setting(env, "sessionDir") || join(piFolder(env), "sessions")
  );
}

export function piArguments({
  trusted,
  model,
  thinkingLevel,
  env,
  reference,
  copyOf,
  onlyTools,
}: Pick<AdapterOpenOptions, "trusted" | "env" | "reference" | "copyOf" | "onlyTools"> &
  Partial<Pick<AdapterOpenOptions, "model" | "thinkingLevel">>): string[] {
  const args = ["--mode", "rpc"];
  if (trusted) args.push("--approve");
  else args.push("--no-approve", "--no-context-files", "--session-dir", piSessionFolder(env));
  if (onlyTools)
    args.push("--no-extensions", "--extension", "builtin:mcp", "--tools", "mcp__whaleshark__*");
  const source = reference ?? copyOf?.reference;
  if (source !== undefined) {
    if (!validSessionId(source)) throw new Error("Pi cannot resume this session id.");
    args.push(reference === undefined ? "--fork" : "--session", source);
  }
  if (model != null) {
    modelParts(model);
    args.push("--model", model);
  }
  if (thinkingLevel != null) {
    if (thinkingLevel.startsWith("-") || !thinkingLevelIdSchema.safeParse(thinkingLevel).success)
      throw new Error("Invalid Pi thinking level.");
    args.push("--thinking", thinkingLevel);
  }
  return args;
}

export function validSessionId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 2048 &&
    !id.startsWith("-") &&
    !/\p{Cc}/u.test(id) &&
    Array.from(id).length <= 1024
  );
}

type Available = { state: "ready"; version: string; program: PiProgram };
export async function piVersion(
  program: PiProgram | undefined,
  env: AgentEnvironment,
  clock: SessionClock,
  signal?: AbortSignal,
): Promise<Available | Exclude<AgentCheck, { state: "ready" }>> {
  const again = signal ? "check again" : "send the message again";
  if (!program)
    return {
      state: "missing",
      version: null,
      message: `Pi is not installed on this connection. Install it, then ${again}.`,
    };
  const found = await readProgramVersion({
    ...program,
    env,
    cwd: home(env),
    clock,
    signal,
    timeoutMs: signal ? checkTimeoutMs : 10000,
  });
  if (!found)
    return {
      state: "unknown",
      version: null,
      message: `Whaleshark could not read the version of Pi. Check that Pi runs, then ${again}.`,
    };
  const version = formatVersion(found);
  if (compareVersions(found, minimumVersions.pi) < 0)
    return {
      state: "outdated",
      version,
      message: `Pi ${version} is older than ${formatVersion(minimumVersions.pi)}, the oldest version Whaleshark supports. Update Pi, then ${again}.`,
    };
  return { state: "ready", version, program };
}

const refreshTimeoutMs = 10_000;

/**
 * Has Pi read its newest model lists, which it keeps in its own folder. A Pi that was just
 * installed or not used for hours otherwise reads them only after it has answered with its old
 * ones. It never rejects: without a network, Pi lists the models it has.
 */
export async function refreshPiModels(
  program: PiProgram,
  { env, signal }: CheckOptions,
  clock: SessionClock,
) {
  // Pi reads its lists on this command even when PI_OFFLINE is set.
  if (/^(1|true|yes)$/i.test(env.PI_OFFLINE ?? "")) return;
  await readExitCode({
    command: program.command,
    args: [...program.args, "update", "--models"],
    cwd: home(env),
    env,
    clock,
    signal,
    timeoutMs: refreshTimeoutMs,
  });
}

export async function checkPi(
  program: PiProgram | undefined,
  { env, signal }: CheckOptions,
  clock: SessionClock,
): Promise<AgentCheck> {
  const start = clock.now();
  const checked = await piVersion(program, env, clock, signal);
  if (checked.state !== "ready") return checked;
  const { version, program: pi } = checked;
  const provider = setting(env, "defaultProvider");
  if (!provider || provider.startsWith("-") || !/^[a-zA-Z0-9_.-]{1,64}$/.test(provider))
    return { state: "ready", version, signInUnknown: true };
  const result = await readExitCode({
    command: pi.command,
    args: [...pi.args, "auth", "check", "--provider", provider],
    cwd: home(env),
    env,
    clock,
    signal,
    timeoutMs: Math.max(0, checkTimeoutMs - (clock.now() - start)),
  });
  if (result === 0) return { state: "ready", version };
  if (result === 1 || result === 2)
    return {
      state: "signed-out",
      version,
      message: `Pi is not signed in to ${provider}, its default provider. Sign in with Pi, then check again.`,
    };
  return {
    state: "unknown",
    version,
    message:
      "Whaleshark could not tell whether Pi is signed in. Check that `pi auth check` runs, then check again.",
  };
}
