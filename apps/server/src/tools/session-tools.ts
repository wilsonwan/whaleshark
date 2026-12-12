import {
  agentIdSchema,
  deliveries,
  maxTitleInputLength,
  maxMessageAttachments,
  maxAttachmentNameLength,
  maxQueueEntryIdLength,
  queueEntryIdSchema,
  requestIdSchema,
  maxRequestIdLength,
  maxOptions,
  maxOptionLabelLength,
  maxWrittenLength,
  maxQuestions,
  maxSessionQueue,
  maxSnoozeMs,
  maxAgentTextLength,
  maxEntityIdLength,
  maxModelIdLength,
  maxThinkingLevelIdLength,
  maxTitleLength,
  maxBranchNameBytes,
  maxBaseNameBytes,
  modelIdSchema,
  permissionModes,
  sessionStates,
  sessionTitleSchema,
  thinkingLevelIdSchema,
  worktreeBaseSchema,
  errorCode,
  type ParsedParams,
  type Result,
  type Session,
  type PermissionMode,
} from "@whaleshark/protocol";
import { z } from "zod";
import { chooseMode } from "../agent-modes.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import type { Projects } from "../projects.ts";
import { CopyError, type Attachments } from "../attachments/attachments.ts";
import { ActionError, activeSender, sender, type SentBy, type Sessions } from "../sessions.ts";
import {
  characters,
  defineTool,
  encodedBytes,
  maxResultBytes,
  textInput,
  type ToolEntry,
} from "./catalogue.ts";
import {
  fitText,
  pageFrom,
  readSession,
  searchSessions,
  summary,
  waitForSessions,
} from "./session-results.ts";

export interface ConversationMethods {
  attachments: Pick<Attachments, "copy" | "check" | "discard">;
  pin(params: ParsedParams<"sessions.pin"> & SentBy): Result<"sessions.pin">;
  snooze(params: ParsedParams<"sessions.snooze"> & SentBy): Result<"sessions.snooze">;
  archive(params: ParsedParams<"sessions.archive"> & SentBy): Promise<Result<"sessions.archive">>;
  setModel(
    params: ParsedParams<"sessions.setModel"> & SentBy,
  ): Promise<Result<"sessions.setModel">>;
  queue(params: ParsedParams<"sessions.queue"> & SentBy): Result<"sessions.queue">;
  unqueue(params: ParsedParams<"sessions.unqueue"> & SentBy): Result<"sessions.unqueue">;
  stop(params: ParsedParams<"sessions.stop"> & SentBy): Promise<Result<"sessions.stop">>;
  answer(params: ParsedParams<"sessions.answer"> & SentBy): Result<"sessions.answer">;
  projects: Pick<Projects, "get" | "list" | "worktreeSettings">;
  agents(): Promise<Result<"agents.list">>;
  models(params: ParsedParams<"agents.models">): Promise<Result<"agents.models">>;
  start(params: ParsedParams<"sessions.start"> & SentBy): Promise<Result<"sessions.start">>;
  send(
    params: ParsedParams<"sessions.send"> & SentBy,
  ): Result<"sessions.send"> | Promise<Result<"sessions.send">>;
  rename(params: ParsedParams<"sessions.rename">): Result<"sessions.rename">;
}

export type Conversation = ConversationMethods & ReturnType<Sessions["conversation"]>;

function toolMessage(name: string, error: MethodError): string {
  if (
    error instanceof ActionError ||
    error instanceof CopyError ||
    (error.code === "invalid_input" && (name === "session_wait" || name === "session_search"))
  )
    return error.message;
  switch (error.code) {
    case errorCode.requestClosed:
      return "The request is no longer open";
    case errorCode.alreadySent:
      return "The message was already handed to the agent";
    case errorCode.sessionBusy:
      return "The session is busy";
    case errorCode.sessionArchived:
      return "The session is archived";
    case errorCode.unsupported:
      return "The agent does not support this action or attachment";
    case errorCode.agentUnavailable:
      return "The agent is unavailable";
    case errorCode.worktreeRemoved:
      return "The worktree was removed";
    case errorCode.invalidParams:
      return "The input does not fit this action";
    case errorCode.timedOut:
      if (name === "session_set_model")
        return "The agent has 30 seconds to list models and 10 seconds to switch model";
      return "The agent did not respond in time";
    case errorCode.notFound:
      if (name === "session_list") return "No project has that id";
      if (name === "session_start") return "The project or worktree base was not found";
      if (name === "session_unqueue") return "The session or queued message was not found";
      if (name === "session_answer") return "The session or request was not found";
      return "No session has that id";
    case errorCode.unknownAgent:
      return "No agent has that id";
    case errorCode.modelUnavailable:
      return "The agent does not offer that model or thinking level";
    case errorCode.invalidBranch:
      return "Give a valid name for the new branch";
    case errorCode.branchExists:
      return "That branch name is already taken";
    case errorCode.gitFailed:
      return "Git could not prepare the worktree";
    case errorCode.worktreeMissing:
      return "The worktree is missing";
    default:
      return "The action could not be completed";
  }
}

function tool<Input, Output>(entry: {
  name: string;
  title: string;
  description: string;
  input: z.ZodType<Input>;
  askFirst?: boolean;
  run: (
    server: Conversation,
    caller: string,
    input: Input,
    signal: AbortSignal,
    logDetail: (detail: string) => void,
    started: number,
  ) => Output | Promise<Output>;
}): ToolEntry {
  return defineTool({
    ...entry,
    area: "sessions",
    core: false,
    askFirst: entry.askFirst ?? false,
    needsTurn: false,
    async run({ conversation: server, session, input, signal, logDetail, started }) {
      if (!server) throw new Error("Session tools need the conversation methods");
      let target: string | undefined;
      const resolved = (id: string) => {
        target ??= id;
        logDetail?.(id);
      };
      try {
        activeSender({ [sender]: { session, signal } });
        if (
          input &&
          typeof input === "object" &&
          "session" in input &&
          typeof input.session === "string"
        ) {
          checkValues(server, session, [input.session]);
          resolved(server.session(input.session).id);
          if (entry.askFirst) server.checkMode(session, input.session);
        }
        const result = await entry.run(
          server,
          session,
          input,
          signal,
          resolved,
          started ?? server.clock.now(),
        );
        const text = JSON.stringify(result);
        return { text };
      } catch (error) {
        if (!(error instanceof MethodError)) {
          server.fail(error);
          throw error;
        }
        const { code, message } = failure(server, session, target, entry.name, error);
        if (
          target ||
          error instanceof CopyError ||
          code === errorCode.limitReached ||
          code === errorCode.tooManySessions
        )
          logDetail?.(target ? target + " " + message : message);
        return {
          error: `${code}: ${message}`,
          code:
            code === "invalid_input"
              ? errorCode.invalidParams
              : Object.values(errorCode).find((value) => value === code),
        };
      }
    },
  });
}

function scrub(server: Conversation, caller: string, target: string | undefined, value: string) {
  return server.scrub(caller, target ? server.scrub(target, value) : value);
}

function forwarded(server: Conversation, caller: string, text: string, limit: number) {
  const clean = server.scrub(caller, text);
  if (characters(clean) > limit)
    throw new ActionError(
      "invalid_input",
      `The text exceeds ${limit} characters after secrets are removed`,
    );
  return clean;
}

function checkValues(server: Conversation, caller: string, values: (string | null | undefined)[]) {
  if (values.some((value) => value != null && server.scrub(caller, value) !== value))
    throw new ActionError("invalid_input", "Give a different identifier or choice");
}

function failure(
  server: Conversation,
  caller: string,
  target: string | undefined,
  name: string,
  error: MethodError,
) {
  const code = error.code === errorCode.invalidParams ? "invalid_input" : error.code;
  const message = cutString(
    scrub(server, caller, target, toolMessage(name, error)).replace(/\p{Cc}/gu, " "),
    800,
  );
  return { code, message };
}

const id = textInput(maxEntityIdLength);
const paths = z.array(z.string().min(1).max(4096)).min(1).max(maxMessageAttachments).optional();
const titleInput = sessionTitleSchema.meta({ maxLength: maxTitleInputLength }).optional();
const branchName = (bytes: number) =>
  z
    .string()
    .min(1)
    .max(bytes)
    .refine((value) => Buffer.byteLength(value) <= bytes);
const startInput = z.strictObject({
  text: textInput(20_000).regex(/\S/u),
  attachments: paths,
  project: id.optional(),
  agent: agentIdSchema.optional(),
  mode: z.enum(permissionModes).meta({ maxLength: 32 }).optional(),
  model: modelIdSchema.max(maxModelIdLength).optional(),
  thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
  title: titleInput,
  worktree: z.boolean().optional(),
  baseBranch: branchName(maxBaseNameBytes).optional(),
  branch: branchName(maxBranchNameBytes).optional(),
});

function startMode(
  server: Conversation,
  agent: string,
  ceiling: PermissionMode,
  requested?: PermissionMode,
) {
  const below = (mode: PermissionMode) =>
    permissionModes.indexOf(mode) <= permissionModes.indexOf(ceiling);
  if (requested && !below(requested)) {
    throw new ActionError(
      errorCode.notAllowed,
      `A session you start cannot have a higher permission mode than yours (${ceiling})`,
    );
  }
  const offered = server.modes
    .offered(agent)
    .map((offer) => offer.mode)
    .filter(below);
  if (requested && !offered.includes(requested)) {
    throw new ActionError(
      errorCode.modeUnavailable,
      `The agent does not offer that mode. Available at or below yours: ${offered.join(", ") || "none"}.`,
    );
  }
  const mode = requested ?? chooseMode(offered, ceiling);
  if (mode === undefined) {
    throw new ActionError(
      errorCode.notAllowed,
      `The agent offers no permission mode at or below yours (${ceiling})`,
    );
  }
  return mode;
}

function countStart(server: Conversation, caller: string, data: Session["data"]) {
  let parent = data.startedBy;
  for (let depth = 1; parent; depth++) {
    if (depth >= 4)
      throw new ActionError(
        errorCode.limitReached,
        "A session can be started at most 4 levels deep",
      );
    parent = server.session(parent).data.startedBy;
  }
  const now = server.clock.now();
  const since = now - 3_600_000;
  for (const [id, times] of server.starts) {
    if (times.at(-1)! <= since) server.starts.delete(id);
  }
  const recent = (server.starts.get(caller) ?? []).filter((at) => at > since);
  if (recent.length >= 10)
    throw new ActionError(
      errorCode.limitReached,
      "A session can start at most 10 sessions in an hour",
    );
  server.starts.set(caller, [...recent, now]);
}

function action(
  server: Conversation,
  caller: string,
  session: string,
  signal: AbortSignal,
): SentBy {
  return { [sender]: { session: caller, signal, check: () => server.checkMode(caller, session) } };
}

async function withFiles<T extends object>(
  server: Conversation,
  from: SentBy,
  agent: string,
  paths: string[] | undefined,
  started: number,
  target: string | undefined,
  run: (ids: string[] | undefined, sending: (session: string) => void) => Promise<T>,
) {
  const source = from[sender];
  const { session: caller, signal } = source;
  const check = () => activeSender(from);
  const clean = (text: string) => scrub(server, caller, target, text);
  check();
  if (!paths) return run(undefined, () => {});
  const copies = await server.attachments.copy(paths, {
    worktree: server.worktree(caller),
    signal,
    scrub: clean,
    check,
    deadline: started + 60_000,
  });
  const ids = copies.map((file) => file.id);
  let sending = false;
  const discard = () => {
    if (!source.delivery) server.attachments.discard(ids);
  };
  signal.addEventListener("abort", discard, { once: true });
  try {
    check();
    server.attachments.check(ids, agent, server.adapter(agent).capabilities);
    const result = await run(ids, (session) => {
      target = session;
      sending = true;
    });
    const files = copies.map(({ id, kind, name, size }) => ({ id, kind, size, name: clean(name) }));
    return fitText(maxAttachmentNameLength, (limit) => ({
      ...result,
      attachments: files.map((file) => {
        const name = cutString(file.name, limit);
        return { ...file, name, ...(name !== file.name && { cut: true }) };
      }),
    }));
  } finally {
    signal.removeEventListener("abort", discard);
    if (!sending || signal.aborted) discard();
  }
}

async function startSession(
  server: Conversation,
  caller: string,
  input: z.output<typeof startInput>,
  signal: AbortSignal,
  logDetail: (id: string) => void,
  started: number,
) {
  const from: SentBy = { [sender]: { session: caller, signal, started: logDetail } };
  activeSender(from);
  const { data, mode: ceiling } = server.session(caller);
  const project = input.project ?? data.project;
  const agent = input.agent ?? data.agent;
  const { model, thinkingLevel, baseBranch, branch } = input;
  checkValues(server, caller, [input.project, input.agent, model, thinkingLevel, input.mode]);
  const settings = server.projects.get(project) && server.projects.worktreeSettings(project);
  const worktree = input.worktree ?? settings?.worktreeByDefault;
  if (!worktree && (branch !== undefined || baseBranch !== undefined)) {
    throw new ActionError("invalid_input", "A branch or base branch needs a new worktree");
  }
  const base =
    baseBranch === undefined
      ? (settings?.defaultBase ?? { kind: "current" as const })
      : { kind: "local" as const, branch: baseBranch };
  if (!worktreeBaseSchema.safeParse(base).success)
    throw new ActionError("invalid_input", "Give a valid local base branch");
  const text = forwarded(server, caller, input.text, 20_000);
  if (
    (branch !== undefined && server.scrub(caller, branch) !== branch) ||
    (baseBranch !== undefined && server.scrub(caller, baseBranch) !== baseBranch)
  ) {
    throw new ActionError("invalid_input", "Give a different branch name");
  }
  const title =
    input.title === undefined
      ? undefined
      : cutString(server.scrub(caller, input.title), maxTitleLength);
  countStart(server, caller, data);
  if (!settings) throw new ActionError(errorCode.notFound, "No project has that id");
  server.adapter(agent);
  server.checkMode(caller, caller);
  const mode = startMode(server, agent, ceiling, input.mode);
  from[sender].check = () => server.checkMessage(caller, { mode });
  return withFiles(
    server,
    from,
    agent,
    input.attachments,
    started,
    undefined,
    async (attachments, sending) => {
      const {
        session: { id },
      } = await server.start({
        project,
        agent,
        mode,
        model,
        thinkingLevel,
        ...from,
        ...(worktree && { worktree: { base, branch, hint: title ?? text } }),
      });
      from[sender].check = () => server.checkMessage(caller, { session: id });
      let delivery: { sent: true } | { sent: false; code: string; message: string };
      try {
        activeSender(from);
        if (title !== undefined) server.rename({ session: id, title });
        activeSender(from);
        sending(id);
        await server.send({
          session: id,
          text: forwarded(server, caller, text, 20_000),
          attachments,
          ...from,
        });
        delivery = { sent: true };
      } catch (error) {
        if (!(error instanceof MethodError) || signal.aborted) throw error;
        delivery = { sent: false, ...failure(server, caller, id, "session_start", error) };
        logDetail(id + " " + delivery.code + " " + delivery.message);
      }
      const child = server.session(id).data;
      const clean = (text: string) => scrub(server, caller, id, text);
      return {
        session: {
          id,
          title: clean(child.title),
          project,
          agent: clean(agent),
          mode,
          model: child.model == null ? child.model : clean(child.model),
          state: child.state,
          worktree: child.worktree ? clean(child.worktree.branch) : null,
        },
        ...delivery,
        note: "This session belongs to the user. You learn its progress only through session_read and session_wait.",
      };
    },
  );
}

const sendInput = z
  .strictObject({
    session: id,
    text: z
      .string()
      .max(40_000)
      .refine((text) => characters(text) <= 20_000)
      .meta({ maxLength: 20_000 }),
    delivery: z.enum(deliveries).meta({ maxLength: 5 }).optional(),
    attachments: paths,
  })
  .refine(({ text, attachments }) => Boolean(attachments) || /\S/u.test(text));

async function sendMessage(
  server: Conversation,
  caller: string,
  input: z.output<typeof sendInput>,
  signal: AbortSignal,
  _log: (detail: string) => void,
  started: number,
) {
  const { session, delivery = "queue" } = input;
  if (session === caller)
    throw new ActionError("invalid_input", "You cannot send a message to your own session");
  const from: SentBy = {
    [sender]: { session: caller, signal, check: () => server.checkMessage(caller, { session }) },
  };
  return withFiles(
    server,
    from,
    server.session(session).data.agent,
    input.attachments,
    started,
    session,
    async (attachments, sending) => {
      const text = forwarded(server, caller, input.text, 20_000);
      sending(session);
      await server.send({ session, delivery, text, attachments, ...from });
      return from[sender].delivery!;
    },
  );
}

const updateInput = z.strictObject({
  session: id,
  title: titleInput,
  pinned: z.boolean().optional(),
  snoozeMinutes: z
    .int()
    .min(0)
    .max(maxSnoozeMs / 60_000)
    .optional(),
  archived: z.boolean().optional(),
});

async function updateSession(
  server: Conversation,
  caller: string,
  input: z.output<typeof updateInput>,
  signal: AbortSignal,
  log: (detail: string) => void,
) {
  const { session, title, pinned, snoozeMinutes, archived } = input;
  const from = action(server, caller, session, signal);
  const applied: string[] = [];
  try {
    if (title !== undefined) {
      activeSender(from);
      server.rename({ session, title: cutString(server.scrub(caller, title), maxTitleLength) });
      applied.push("title");
    }
    if (pinned !== undefined) {
      activeSender(from);
      server.pin({ session, pinned, ...from });
      applied.push("pinned");
    }
    if (snoozeMinutes !== undefined) {
      activeSender(from);
      server.snooze({
        session,
        until: snoozeMinutes === 0 ? null : server.clock.now() + 60_000 * snoozeMinutes,
        ...from,
      });
      applied.push("snoozeMinutes");
    }
    if (archived !== undefined) {
      activeSender(from);
      if (archived && session === caller)
        throw new ActionError(errorCode.sessionBusy, "You cannot archive your own session");
      await server.archive({ session, archived, ...from });
      applied.push("archived");
    }
    if (!applied.length) throw new ActionError("invalid_input", "Give at least one change");
    return { applied };
  } catch (error) {
    if (!applied.length || !(error instanceof MethodError) || signal.aborted) throw error;
    const result = failure(server, caller, session, "session_update", error);
    log(session + " " + result.code + " " + result.message);
    return { applied, ...result };
  }
}

export const sessionTools = [
  tool({
    name: "agent_list",
    title: "List agents or models",
    description:
      "List agents on this machine with availability, permission modes and capabilities. Give an agent id to list its models and thinking levels.",
    input: z.strictObject({ agent: agentIdSchema.optional() }),
    async run(server, caller, { agent }) {
      const clean = (value: string) => server.scrub(caller, value);
      if (agent === undefined) {
        const { agents } = await server.agents();
        const result = fitText(maxAgentTextLength, (size) => ({
          agents: agents.map(
            ({ id, name, state, message, permissionModes, tools, capabilities }) => ({
              id,
              name: cutString(clean(name), size),
              state,
              message: message === null ? null : cutString(clean(message), size),
              permissionModes,
              tools,
              capabilities,
            }),
          ),
        }));
        if (encodedBytes(result) <= maxResultBytes) return result;
        const partial = { ...result, omitted: 0 };
        while (encodedBytes(partial) > maxResultBytes) {
          partial.agents.pop();
          partial.omitted++;
        }
        return partial;
      }
      const { models } = await server.models({ agent });
      const result = {
        models: models.map(({ id, name, default: preferred, thinkingLevels }) => ({
          id: clean(id),
          name: clean(name),
          default: preferred,
          thinkingLevels: thinkingLevels.map((level) => clean(level.id)),
        })),
        omitted: 0,
      };
      while (encodedBytes(result) > maxResultBytes) {
        result.models.pop();
        result.omitted++;
      }
      return result;
    },
  }),
  tool({
    name: "project_list",
    title: "List projects",
    description:
      "List projects on this machine by name, with path and trust. Pass next as offset for another page.",
    input: z.strictObject({ offset: z.int().min(0).max(10_000).optional() }),
    run(server, caller, { offset = 0 }) {
      return pageFrom(
        server.projects.list(),
        offset,
        ({ id, name, path, trust }) => {
          const clean = server.scrub(caller, path);
          const short = cutString(clean, 200);
          return {
            id,
            name: server.scrub(caller, name),
            path: short,
            ...(short !== clean && { pathCut: true }),
            trust,
          };
        },
        (projects, next) => ({ projects, next }),
      );
    },
  }),
  tool({
    name: "session_start",
    title: "Start a session",
    description:
      "Start a top-level session for the user with a first message and optional attachments by absolute path. Defaults to your project, agent and at most your permissions. Returns the session and whether the message was sent. Read or wait for progress.",
    input: startInput,
    askFirst: true,
    run: startSession,
  }),
  tool({
    name: "session_list",
    title: "List sessions",
    description:
      "List unarchived sessions by latest activity. Filter by project, states or startedByMe. Pass next as offset for another page.",
    input: z.strictObject({
      project: id.optional(),
      states: z
        .array(z.enum(sessionStates).meta({ maxLength: 16 }))
        .min(1)
        .max(6)
        .optional(),
      startedByMe: z.boolean().optional(),
      offset: z.int().min(0).max(2000).optional(),
    }),
    run(server, caller, { project, states, startedByMe, offset = 0 }) {
      if (project !== undefined && !server.projects.get(project))
        throw new ActionError(errorCode.notFound, "No project has that id");
      const rows = server
        .active()
        .filter(
          ({ data }) =>
            (project === undefined || project === data.project) &&
            (!states || states.includes(data.state)) &&
            (!startedByMe || data.startedBy === caller),
        );
      return pageFrom(
        rows,
        offset,
        (row) => summary(server, caller, row),
        (sessions, next) => ({ sessions, next, total: rows.length }),
      );
    },
  }),
  tool({
    name: "session_search",
    title: "Search sessions",
    description:
      "Find sessions by words in the title and project name, including archived sessions. Pass next as cursor for more, even after an empty page.",
    input: z.strictObject({
      query: textInput(200).regex(/\S/u),
      cursor: textInput(200).optional(),
    }),
    run: (server, caller, { query, cursor }) => searchSessions(server, caller, query, cursor),
  }),
  tool({
    name: "session_read",
    title: "Read a session",
    description:
      "Read details and the newest timeline items of any session, including archived sessions. When older is true, pass the first seq as before, or next if the page contains only hidden items.",
    input: z.strictObject({
      session: id,
      before: z.int().positive().optional(),
      itemChars: z.int().min(200).max(4000).optional(),
    }),
    run: (server, caller, { session, before, itemChars = 1000 }) =>
      readSession(server, caller, session, before, itemChars),
  }),
  tool({
    name: "session_wait",
    title: "Wait for sessions",
    description:
      "Wait up to 60 seconds for any named session other than your own to leave working. Returns all their states, open requests and latest agent messages.",
    input: z.strictObject({
      sessions: z
        .array(id)
        .min(1)
        .max(8)
        .refine((ids) => new Set(ids).size === ids.length)
        .meta({ uniqueItems: true }),
      timeoutMs: z.int().min(1000).max(60_000).optional(),
    }),
    run: (server, caller, { sessions, timeoutMs = 30_000 }, signal) =>
      waitForSessions(server, caller, sessions, timeoutMs, signal),
  }),
  tool({
    name: "session_send",
    title: "Send a message to another session",
    description:
      "Start a turn, queue a follow-up (the default during a turn), or steer a running agent. Attach up to ten files by absolute path. Returns delivery and any queue entry id.",
    askFirst: true,
    input: sendInput,
    run: sendMessage,
  }),
  tool({
    name: "session_stop",
    title: "Stop another session",
    description: "Stop a running turn or end a hold. Returns the resulting session state.",
    askFirst: true,
    input: z.strictObject({ session: id }),
    async run(server, caller, { session }, signal) {
      if (session === caller)
        throw new ActionError("invalid_input", "Finish your own turn to stop it");
      await server.stop({ session, ...action(server, caller, session, signal) });
      return { state: server.session(session).data.state };
    },
  }),
  tool({
    name: "session_update",
    title: "Organise a session",
    description:
      "Set a title, pin, snooze (zero minutes wakes), or archive, in that order. Returns the changes applied before any failure.",
    askFirst: true,
    input: updateInput,
    run: updateSession,
  }),
  tool({
    name: "session_set_model",
    title: "Change a session’s model",
    description:
      "Choose a model and thinking level from agent_list, or null for the default. Returns the saved choice.",
    askFirst: true,
    input: z.strictObject({
      session: id,
      model: modelIdSchema.max(maxModelIdLength).nullable(),
      thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).nullable().optional(),
    }),
    async run(server, caller, { session, model, thinkingLevel = null }, signal) {
      if (model === null && thinkingLevel !== null)
        throw new ActionError("invalid_input", "A thinking level needs a model");
      checkValues(server, caller, [model, thinkingLevel]);
      await server.setModel({
        session,
        model,
        thinkingLevel,
        ...action(server, caller, session, signal),
      });
      const { data } = server.session(session);
      const clean = (value: string | null | undefined) =>
        value == null ? null : scrub(server, caller, session, value);
      return { model: clean(data.model), thinkingLevel: clean(data.thinkingLevel) };
    },
  }),
  tool({
    name: "session_queue",
    title: "Read a session’s message queue",
    description:
      "List queued messages in order with sender, text and attachment count. Pass next as offset for another page.",
    input: z.strictObject({ session: id, offset: z.int().min(0).max(maxSessionQueue).optional() }),
    run(server, caller, { session, offset = 0 }, signal) {
      const { entries } = server.queue({ session, [sender]: { session: caller, signal } });
      return pageFrom(
        entries,
        offset,
        ({ id, kind, at, from, attachments, text }) => {
          const clean = scrub(server, caller, session, text);
          const short = cutString(clean, 400);
          return {
            id,
            kind,
            at,
            from,
            attachmentCount: attachments?.length ?? 0,
            text: short,
            ...(short !== clean && { cut: true }),
          };
        },
        (entries, next) => ({ entries, next }),
      );
    },
  }),
  tool({
    name: "session_unqueue",
    title: "Remove a queued message",
    description:
      "Remove your own follow-up or held message by entry id. A held steer may already have reached the agent.",
    askFirst: true,
    input: z.strictObject({ session: id, entry: queueEntryIdSchema.max(maxQueueEntryIdLength) }),
    run(server, caller, { session, entry }, signal) {
      checkValues(server, caller, [entry]);
      return server.unqueue({ session, entry, ...action(server, caller, session, signal) });
    },
  }),
  tool({
    name: "session_answer",
    title: "Answer a question from a session you started",
    description:
      "Answer ordinary questions in order with chosen option labels and optional written text, or dismiss with null. Only a person can answer approvals, secrets, trust and person-only questions.",
    askFirst: true,
    input: z.strictObject({
      session: id,
      request: requestIdSchema.max(maxRequestIdLength),
      answers: z
        .array(
          z.strictObject({
            chosen: z.array(textInput(maxOptionLabelLength)).max(maxOptions),
            written: textInput(maxWrittenLength).nullable(),
          }),
        )
        .min(1)
        .max(maxQuestions)
        .nullable(),
    }),
    run(server, caller, { session, request, answers }, signal) {
      checkValues(server, caller, [request]);
      const cleaned =
        answers?.map(({ chosen, written }) => {
          checkValues(server, caller, chosen);
          return {
            chosen,
            written: written === null ? null : forwarded(server, caller, written, maxWrittenLength),
          };
        }) ?? null;
      server.answer({
        session,
        request,
        answer: { kind: "question", answers: cleaned },
        ...action(server, caller, session, signal),
      });
      return { outcome: answers === null ? "dismissed" : "answered" };
    },
  }),
];
