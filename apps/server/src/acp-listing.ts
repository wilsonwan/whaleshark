import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CheckOptions } from "./adapter.ts";
import type { AcpProgram } from "./acp.ts";
import { readSessionId, type AgentFacts } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { modelOptions } from "./acp-models.ts";
import { AcpLink } from "./acp-stream.ts";
import { isObject } from "./acp-updates.ts";
import { killProcessGroup, spawnAgentProcess, type AgentProcess } from "./agent-process.ts";
import { readExitCode } from "./agent-versions.ts";
import type { SessionClock } from "./timeline.ts";

const failed = "The agent could not list its models and remove the temporary session.";

export async function listAcpModels(
  hooks: AcpHooks,
  { env, signal }: CheckOptions,
  clock: SessionClock,
  locate: (folder: string) => Promise<AcpProgram>,
  initialize: unknown,
  validate: (result: unknown) => AgentFacts,
) {
  const deadline = clock.now() + 20_000;
  let agent: AgentProcess | undefined;
  let folder: string | undefined;
  let pid: number | undefined;
  let decision = false;
  let cleanupError = false;
  let ended = false;
  const remove = () => {
    if (pid !== undefined) killProcessGroup(pid);
    if (folder) rmSync(folder, { recursive: true, force: true });
  };
  const end = () => {
    ended = true;
    link.close();
    void agent?.close();
  };
  const link = new AcpLink({
    clock,
    write: (line, written) => agent?.write(line, written),
    pauseOutput: () => agent?.pauseOutput(),
    resumeOutput: () => agent?.resumeOutput(),
    onCleanupError: () => {
      cleanupError = true;
    },
    onPermission: () => {
      decision = true;
      return { outcome: { outcome: "cancelled" } };
    },
    onQuestion: () => {
      decision = true;
      return { action: "cancel" };
    },
    rawLog: () => {},
    log: () => {},
    drop: () => {},
    onUpdate: () => {},
  });
  const ask = async (method: string, params: unknown) => {
    const remaining = deadline - clock.now();
    if (decision || ended || remaining <= 0) throw new Error(failed);
    return link.request(method, params, Math.min(remaining, 10_000));
  };
  try {
    signal.throwIfAborted();
    folder = mkdtempSync(join(tmpdir(), "whaleshark-acp-"));
    process.once("exit", remove);
    const program = await locate(folder);
    signal.throwIfAborted();
    signal.addEventListener("abort", end, { once: true });
    agent = spawnAgentProcess({
      command: program.command,
      args: [...program.args, ...hooks.args],
      env,
      folder,
      sessionId: "the ACP model listing",
      log: () => {},
      rawLog: () => {},
      processes: {
        add: (id) => {
          pid = id;
        },
        remove: () => {
          pid = undefined;
        },
      },
      onOutput: (text) => link.push(text),
      onOutputEnd: end,
      onExit: end,
    });
    await agent.started;
    const facts = validate(await ask("initialize", initialize));
    const deletion = facts.sessionCapabilities.includes("delete");
    if (!deletion && !hooks.forget) throw new Error(failed);
    if (
      hooks.authMethod !== undefined &&
      !isObject(await ask("authenticate", { methodId: hooks.authMethod }))
    )
      throw new Error(failed);
    const answer = await ask("session/new", { cwd: folder, mcpServers: [] });
    const sessionId = readSessionId(answer);
    if (!sessionId) throw new Error(failed);
    signal.removeEventListener("abort", end);
    let stopInspection: () => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      stopInspection = () => reject(new Error(failed));
    });
    try {
      const state = modelOptions(answer);
      if (!state) throw new Error(failed);
      if (hooks.inspectLevels) {
        signal.throwIfAborted();
        signal.addEventListener("abort", stopInspection, { once: true });
        for (const model of state.models) {
          if (model.default) continue;
          const selected = modelOptions(
            await Promise.race([
              ask("session/set_config_option", {
                sessionId,
                configId: state.modelId,
                value: model.id,
              }),
              interrupted,
            ]),
          );
          if (!selected || selected.modelId !== state.modelId || selected.current?.id !== model.id)
            throw new Error(failed);
          model.thinkingLevels = selected.current.thinkingLevels;
          model.defaultThinkingLevel = selected.current.defaultThinkingLevel;
        }
      }
      return state.models;
    } finally {
      signal.removeEventListener("abort", stopInspection);
      await clean(sessionId, folder);
    }
    async function clean(sessionId: string, folder: string) {
      let closed = !facts.close;
      if (facts.close) {
        try {
          closed = isObject(await link.request("session/close", { sessionId }, 2000));
        } catch {}
      }
      signal.addEventListener("abort", end, { once: true });
      const forget = hooks.forget;
      const removed = deletion
        ? isObject(
            await link.request(
              "session/delete",
              { sessionId },
              Math.min(10_000, deadline + 10_000 - clock.now()),
            ),
          )
        : forget &&
          /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(sessionId) &&
          forget.accepts(sessionId) &&
          (await readExitCode({
            command: program.command,
            args: [...program.args, ...forget.args, sessionId],
            env,
            cwd: folder,
            clock,
            signal: signal.aborted ? undefined : signal,
            timeoutMs: Math.min(10_000, deadline + 10_000 - clock.now()),
          })) === 0;
      if (facts.sessionCapabilities.includes("list")) {
        const checked = await link.request(
          "session/list",
          { cwd: folder },
          Math.min(2000, deadline + 10_000 - clock.now()),
        );
        if (
          !isObject(checked) ||
          !Array.isArray(checked.sessions) ||
          checked.sessions.length !== 0 ||
          checked.nextCursor != null
        )
          throw new Error(failed);
      }
      await link.settled();
      if (!closed || !removed || cleanupError || decision || signal.aborted)
        throw new Error(failed);
    }
  } catch {
    throw new Error(failed);
  } finally {
    signal.removeEventListener("abort", end);
    link.close();
    await agent?.close();
    process.off("exit", remove);
    if (folder)
      await rm(folder, { recursive: true, force: true }).catch(() => {
        throw new Error(failed);
      });
  }
}
