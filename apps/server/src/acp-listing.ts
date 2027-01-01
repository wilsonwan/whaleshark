import type { ProgramTree } from "./program-tree.ts";
import {
  type AgentModel,
  conversationHeldText,
  errorCode,
  maxMessageAttachments,
} from "@whaleshark/protocol";
import { conversationHeld } from "./failure-words.ts";
import { MethodError } from "./method-error.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcript, type CliConversation } from "./cli-conversations.ts";
import { AcpMapping } from "./acp-mapping.ts";
import type { CheckOptions, CliOptions, TitleOptions } from "./adapter.ts";
import type { AcpProgram } from "./acp.ts";
import { readSessionId, type AgentFacts } from "./acp-answers.ts";
import { authentication } from "./acp-opening.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { modelOptions } from "./acp-models.ts";
import { AcpLink } from "./acp-stream.ts";
import { isObject, blockText } from "./acp-updates.ts";
import { spawnAgentProcess, type AgentProcess } from "./agent-process.ts";
import { readExitCode, removedOrAbsent } from "./agent-versions.ts";
import type { SessionClock } from "./timeline.ts";

export const sessionlessFailure = "The agent could not list its models.";
const listingFailure = "The agent could not list its models and remove the temporary session.";

export async function listAcpModels(
  hooks: AcpHooks,
  options: CheckOptions,
  clock: SessionClock,
  locate: (folder: string) => Promise<AcpProgram>,
  initialize: unknown,
  validate: (result: unknown) => AgentFacts,
) {
  const read = hooks.initializeModels;
  if (read)
    return isolatedAcp(hooks, options, clock, locate, initialize, validate, {
      initialized: async (reply) => {
        const models = read(reply, options.clean);
        if (!models.length) throw new Error(sessionlessFailure);
        return models;
      },
    });
  return isolatedAcp(
    hooks,
    options,
    clock,
    locate,
    initialize,
    validate,
    async ({ answer, sessionId, ask }) => {
      const state = modelOptions(answer, options.clean);
      if (!state) throw new Error(listingFailure);
      if (hooks.inspectLevels) await inspectLevels(state, sessionId, ask, options.clean);
      return state.models;
    },
  );
}

export async function inspectLevels(
  state: NonNullable<ReturnType<typeof modelOptions>>,
  sessionId: string,
  ask: TemporarySession["ask"],
  clean: CheckOptions["clean"],
) {
  if (state.modelId === null) return;
  for (const model of state.models) {
    if (model.default) continue;
    const selected = modelOptions(
      await ask("session/set_config_option", {
        sessionId,
        configId: state.modelId,
        value: model.id,
      }),
      clean,
    );
    if (!selected || selected.modelId !== state.modelId || selected.current?.id !== model.id)
      throw new Error(listingFailure);
    model.thinkingLevels = selected.current.thinkingLevels;
    model.defaultThinkingLevel = selected.current.defaultThinkingLevel;
  }
}

export async function inspectModelLevels(
  { answer, sessionId, ask }: Pick<TemporarySession, "answer" | "sessionId" | "ask">,
  options: Pick<CheckOptions, "clean" | "addedModelIds">,
  models: AgentModel[],
  inspect: ReadonlySet<string>,
) {
  const state = modelOptions(answer, options.clean);
  if (!state?.modelId) return;
  for (const entry of state.models) {
    if (!inspect.has(entry.id)) continue;
    const selected: ReturnType<typeof modelOptions> = entry.default
      ? state
      : modelOptions(
          await ask("session/set_config_option", {
            sessionId,
            configId: state.modelId,
            value: entry.id,
          }),
          options.clean,
        );
    if (
      !selected ||
      selected.modelId !== state.modelId ||
      selected.current?.id !== entry.id ||
      selected.ambiguous
    )
      continue;
    const current = selected.current;
    const model = models.find((m) => m.id === entry.id);
    if (model) {
      if (current.thinkingLevels.length) {
        model.thinkingLevels = current.thinkingLevels;
        model.defaultThinkingLevel = current.defaultThinkingLevel;
      }
    } else if (options.addedModelIds?.includes(entry.id))
      models.push({ ...current, default: false, added: true });
  }
}

interface TemporarySession {
  answer: unknown;
  sessionId: string;
  link: AcpLink;
  ask: (method: string, params: unknown) => Promise<unknown>;
}

interface TitleProcess extends Pick<TitleOptions, "folder" | "processes"> {
  setup: NonNullable<AcpHooks["titleSetup"]>;
  onUpdate(params: unknown): boolean;
}

export async function isolatedAcp<T>(
  hooks: AcpHooks,
  options: CheckOptions,
  clock: SessionClock,
  locate: (folder: string) => Promise<AcpProgram>,
  initialize: unknown,
  validate: (result: unknown) => AgentFacts,
  work:
    | ((session: TemporarySession) => Promise<T>)
    | {
        cwd?: string;
        stderr?: (text: string) => void;
        onUpdate?: (params: unknown) => void;
        initialized: (
          reply: unknown,
          ask: TemporarySession["ask"],
          folder: string,
          facts: AgentFacts,
        ) => Promise<T>;
      },
  title?: TitleProcess,
) {
  const { env, signal } = options;
  const failed = title
    ? "The agent could not write a title and remove the temporary session."
    : typeof work === "function"
      ? listingFailure
      : sessionlessFailure;
  const deadline = title ? Infinity : clock.now() + (hooks.custom ? 120_000 : 20_000);
  let agent: AgentProcess | undefined;
  let folder: string | undefined;
  let tree: ProgramTree | undefined;
  let decision = false;
  let cleanupError = false;
  let ended = false;
  const remove = () => {
    tree?.force();
    if (folder) rmSync(folder, { recursive: true, force: true });
  };
  const end = () => {
    ended = true;
    link.close();
    void agent?.close();
  };
  let stopInspection = () => {};
  function refuse() {
    decision = true;
    stopInspection();
  }
  const link = new AcpLink({
    clean: options.clean,
    clock,
    write: (line, written) => (agent ? agent.write(line, written) : written("skipped")),
    pauseOutput: () => agent?.pauseOutput(),
    resumeOutput: () => agent?.resumeOutput(),
    onCleanupError: () => {
      cleanupError = true;
    },
    onInvalidLine: typeof work === "function" ? undefined : end,
    onUnsupportedRequest: title ? refuse : undefined,
    onPermission: () => {
      refuse();
      return { outcome: { outcome: "cancelled" } };
    },
    onQuestion: () => {
      refuse();
      return { action: "cancel" };
    },
    rawLog: () => {},
    log: () => {},
    drop: title ? refuse : () => {},
    onUpdate: (params) => {
      if (typeof work !== "function") work.onUpdate?.(params);
      if (title && !title.onUpdate(params)) refuse();
    },
  });
  const ask = async (method: string, params: unknown) => {
    const remaining = deadline - clock.now();
    if (decision || ended || signal.aborted || remaining <= 0) throw new Error(failed);
    return link.request(
      method,
      params,
      method === "session/prompt" ? undefined : Math.min(remaining, hooks.custom ? 90_000 : 10_000),
    );
  };
  try {
    signal.throwIfAborted();
    folder = title?.folder ?? mkdtempSync(join(tmpdir(), "whaleshark-acp-"));
    if (!title) process.once("exit", remove);
    const program = await locate(folder);
    signal.throwIfAborted();
    signal.addEventListener("abort", end, { once: true });
    agent = spawnAgentProcess({
      command: program.command,
      args: [...program.args, ...hooks.args, ...(title?.setup.args ?? [])],
      env,
      folder: typeof work === "function" ? folder : (work.cwd ?? folder),
      sessionId: title ? "the ACP title" : "the ACP model listing",
      log: () => {},
      rawLog: () => {},
      onStderr: typeof work === "function" ? undefined : work.stderr,
      clock,
      processes: title?.processes ?? {
        needsTree: true,
        add: (_pid, _mark, started) => {
          tree = started;
        },
        remove: () => {
          tree = undefined;
        },
      },
      onOutput: (text) => link.push(text),
      onOutputEnd: end,
      onExit: end,
    });
    await agent.started;
    const reply = await ask("initialize", initialize);
    const facts = validate(reply);
    if (typeof work !== "function") {
      await link.settled();
      if (decision || signal.aborted) throw new Error(failed);
      return await work.initialized(reply, ask, work.cwd ?? folder, facts);
    }
    const deletion = (!title || hooks.titleDelete) && facts.sessionCapabilities.includes("delete");
    const forget = title && hooks.titleDelete ? undefined : hooks.forget;
    if (!deletion && !forget) throw new Error(failed);
    if (
      hooks.authMethod !== undefined &&
      !isObject(await ask("authenticate", authentication(hooks)))
    )
      throw new Error(failed);
    const answer = await ask("session/new", {
      ...title?.setup.settings,
      cwd: folder,
      mcpServers: [],
    });
    const sessionId = readSessionId(answer);
    if (!sessionId) throw new Error(failed);
    signal.removeEventListener("abort", end);
    const accepted =
      !deletion &&
      forget &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(sessionId) &&
      forget.accepts(sessionId);
    try {
      await link.settled();
      if (decision || ended || (!deletion && !accepted)) throw new Error(failed);
      signal.throwIfAborted();
      const interrupted = new Promise<never>((_, reject) => {
        stopInspection = () => reject(new Error(failed));
      });
      signal.addEventListener("abort", stopInspection, { once: true });
      return await Promise.race([work({ answer, sessionId, link, ask }), interrupted]);
    } finally {
      signal.removeEventListener("abort", stopInspection);
      if (title && (decision || signal.aborted)) {
        await link.repliesQueued();
        if (link.outstanding(link.nextId - 1) === "session/prompt")
          await link.notify("session/cancel", { sessionId });
      }
      await clean(sessionId, folder);
    }
    async function clean(sessionId: string, folder: string) {
      let closed = !facts.close;
      if (facts.close) {
        try {
          closed = isObject(await link.request("session/close", { sessionId }, 2000));
        } catch {
          closed = false;
        }
      }
      const afterExit = !deletion && forget?.afterExit;
      if (afterExit) {
        if (!facts.close || !closed) throw new Error(failed);
        await link.settled();
        link.close();
        await agent?.close();
      }
      signal.addEventListener("abort", end, { once: true });
      const timeoutMs = Math.min(
        title && signal.aborted ? 2000 : 10_000,
        deadline + 10_000 - clock.now(),
      );
      const removeSession = async (command: NonNullable<AcpHooks["forget"]>) => {
        const run = {
          command: program.command,
          args: [...program.args, ...command.args, sessionId],
          env,
          cwd: folder,
          clock,
          signal: signal.aborted ? undefined : signal,
          timeoutMs,
        };
        return afterExit
          ? timeoutMs > 0 && removedOrAbsent(run, afterExit.notFound(sessionId))
          : (await readExitCode(run)) === 0;
      };
      const removed = deletion
        ? isObject(await link.request("session/delete", { sessionId }, timeoutMs))
        : accepted && forget && (await removeSession(forget));
      if (!afterExit && facts.sessionCapabilities.includes("list")) {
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
  } catch (error) {
    if (error instanceof MethodError && (hooks.custom || error.code === errorCode.conflict))
      throw error;
    throw new Error(failed);
  } finally {
    signal.removeEventListener("abort", end);
    if (title && decision) await link.repliesQueued();
    link.close();
    await agent?.close();
    process.off("exit", remove);
    if (folder && !title)
      await rm(folder, { recursive: true, force: true }).catch(() => {
        throw new Error(failed);
      });
  }
}

export async function acpCli(
  hooks: AcpHooks,
  options: CliOptions,
  clock: SessionClock,
  locate: (folder: string) => Promise<AcpProgram>,
  initialize: unknown,
  validate: (result: unknown) => AgentFacts,
  reference?: string,
) {
  const { project } = options;
  const isolation = reference && !project?.trusted ? (hooks.untrusted ?? "refuse") : undefined;
  if (isolation === "refuse")
    throw new MethodError(
      project?.ask ? errorCode.trustRequired : errorCode.notAllowed,
      "Trust this folder before continuing.",
    );
  if (isolation) hooks = { ...hooks, args: [...hooks.args, ...isolation.args] };
  const sink = transcript(options.clean);
  const mapping = new AcpMapping(hooks, { ...sink, replayingHistory: true });
  let loading = false;
  let selection: ReturnType<typeof modelOptions>;
  let user:
    | { id: unknown; text: string; parts: unknown[]; images: number; timestamp: unknown }
    | undefined;
  function flushUser() {
    if (!user) return;
    mapping.endTurn({ outcome: "done" });
    sink.at(user.timestamp);
    if (user.text) user.parts.push({ type: "text", text: user.text });
    sink.user(user.parts);
    mapping.beginTurn();
    user = undefined;
  }
  return isolatedAcp(hooks, options, clock, locate, initialize, validate, {
    onUpdate(params) {
      if (
        !loading ||
        !isObject(params) ||
        params.sessionId !== reference ||
        !isObject(params.update)
      )
        return;
      const { sessionUpdate, content, messageId, timestamp } = params.update;
      if (sessionUpdate === "config_option_update")
        selection = modelOptions(params.update, options.clean, true) ?? selection;
      if (sessionUpdate === "user_message_chunk" && isObject(content)) {
        if (user?.id !== messageId) flushUser();
        user ??= { id: messageId, text: "", parts: [], images: 0, timestamp };
        if (content.type === "image") {
          if (user.text) user.parts.push({ type: "text", text: user.text });
          user.text = "";
          user.parts.push(
            user.images++ < maxMessageAttachments ? content : { type: "text", text: "Image" },
          );
        } else user.text = sink.append(user.text, blockText(content) ?? "");
      } else {
        flushUser();
        sink.at(timestamp);
        if (sessionUpdate === "compaction_update" || sessionUpdate === "usage_update")
          mapping.conversation(params.update, !!hooks.contextUsage);
        else mapping.update(params);
      }
    },
    async initialized(_, ask, _folder, facts) {
      const rows: CliConversation[] = [];
      if (!facts.load || !facts.sessionCapabilities.includes("list")) return rows;
      if (hooks.authMethod !== undefined) await ask("authenticate", authentication(hooks));
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await ask("session/list", { cursor });
        if (!isObject(page) || !Array.isArray(page.sessions)) break;
        for (const entry of page.sessions) {
          if (!isObject(entry)) continue;
          const { sessionId, cwd, title, updatedAt } = entry;
          if (typeof sessionId !== "string" || typeof cwd !== "string") continue;
          const row: CliConversation = {
            reference: sessionId,
            folder: cwd,
            title: typeof title === "string" && title.trim() ? title : hooks.name + " conversation",
            updated: typeof updatedAt === "string" ? Date.parse(updatedAt) || 0 : 0,
          };
          if (reference === sessionId && cwd === project?.folder) {
            options.beforeLoad?.(row);
            mapping.setSession(reference);
            mapping.beginTurn();
            loading = true;
            const loaded = await ask("session/load", {
              sessionId,
              cwd,
              mcpServers: [],
              _meta: isolation?.settings,
            }).catch((error: unknown) => {
              if (error instanceof Error && conversationHeld.test(error.message))
                throw new MethodError(errorCode.conflict, conversationHeldText);
              throw error;
            });
            loading = false;
            const state = modelOptions(loaded, options.clean, true) ?? selection;
            if (hooks.models && state && (state.current || state.retired)) {
              const { current } = state;
              row.offered = !!current && options.clean.whole(current.id) === current.id;
              if (current && row.offered) {
                row.model = current.id;
                const level = current.defaultThinkingLevel;
                if (level && options.clean.whole(level) === level) row.thinkingLevel = level;
              }
            }
            flushUser();
            mapping.endTurn({ outcome: "done" });
            row.items = sink.items();
            return [row];
          }
          rows.push(row);
        }
        if (typeof page.nextCursor !== "string" || seen.has(page.nextCursor)) break;
        cursor = page.nextCursor;
        seen.add(cursor);
      } while (seen.size < 100);
      return rows;
    },
  });
}
