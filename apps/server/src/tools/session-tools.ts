import {
  agentIdSchema,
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
import { activeSender, sender, type SentBy, type Sessions } from "../sessions.ts";
import {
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
  switch (error.code) {
    case errorCode.notFound:
      if (name === "session_list") return "No project has that id";
      if (name === "session_start") return "The project or worktree base was not found";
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
      return error.message;
  }
}

function tool<Input, Output>(entry: {
  name: string;
  title: string;
  description: string;
  input: z.ZodType<Input>;
  run: (
    server: Conversation,
    caller: string,
    input: Input,
    signal: AbortSignal,
    logDetail?: (detail: string) => void,
  ) => Output | Promise<Output>;
}): ToolEntry {
  return defineTool({
    ...entry,
    area: "sessions",
    core: false,
    askFirst: entry.name === "session_start",
    needsTurn: false,
    async run({ conversation: server, session, input, signal, logDetail }) {
      if (!server) throw new Error("Session tools need the conversation methods");
      try {
        const result = await entry.run(server, session, input, signal, logDetail);
        const text = JSON.stringify(result);
        return { text };
      } catch (error) {
        if (!(error instanceof MethodError)) {
          server.fail(error);
          throw error;
        }
        const code = error.code === errorCode.invalidParams ? "invalid_input" : error.code;
        const message = cutString(
          server.scrub(session, toolMessage(entry.name, error)).replace(/\p{Cc}/gu, " "),
          1024,
        );
        if (code === errorCode.limitReached || code === errorCode.tooManySessions)
          logDetail?.(message);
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

const id = textInput(maxEntityIdLength);
const branchName = (bytes: number) =>
  z
    .string()
    .min(1)
    .max(bytes)
    .refine((value) => Buffer.byteLength(value) <= bytes);
const startInput = z.strictObject({
  text: textInput(20_000).regex(/\S/u),
  project: id.optional(),
  agent: agentIdSchema.optional(),
  mode: z.enum(permissionModes).meta({ maxLength: 32 }).optional(),
  model: modelIdSchema.max(maxModelIdLength).optional(),
  thinkingLevel: thinkingLevelIdSchema.max(maxThinkingLevelIdLength).optional(),
  title: sessionTitleSchema.meta({ maxLength: maxTitleLength }).optional(),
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
    throw new MethodError(
      errorCode.notAllowed,
      `A session you start cannot have a higher permission mode than yours (${ceiling})`,
    );
  }
  const offered = server.modes
    .offered(agent)
    .map((offer) => offer.mode)
    .filter(below);
  if (requested && !offered.includes(requested)) {
    throw new MethodError(
      errorCode.modeUnavailable,
      `The agent does not offer that mode. Available at or below yours: ${offered.join(", ") || "none"}.`,
    );
  }
  const mode = requested ?? chooseMode(offered, ceiling);
  if (mode === undefined) {
    throw new MethodError(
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
      throw new MethodError(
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
    throw new MethodError(
      errorCode.limitReached,
      "A session can start at most 10 sessions in an hour",
    );
  server.starts.set(caller, [...recent, now]);
}

async function startSession(
  server: Conversation,
  caller: string,
  input: z.output<typeof startInput>,
  signal: AbortSignal,
  logDetail?: (id: string) => void,
) {
  const from = { [sender]: { session: caller, signal, started: logDetail } };
  activeSender(from);
  const { data, mode: ceiling } = server.session(caller);
  const project = input.project ?? data.project;
  const agent = input.agent ?? data.agent;
  const { model, thinkingLevel, baseBranch, branch } = input;
  const settings = server.projects.get(project) && server.projects.worktreeSettings(project);
  const worktree = input.worktree ?? settings?.worktreeByDefault;
  if (!worktree && (branch !== undefined || baseBranch !== undefined)) {
    throw new MethodError("invalid_input", "A branch or base branch needs a new worktree");
  }
  const base =
    baseBranch === undefined
      ? (settings?.defaultBase ?? { kind: "current" as const })
      : { kind: "local" as const, branch: baseBranch };
  if (!worktreeBaseSchema.safeParse(base).success)
    throw new MethodError("invalid_input", "Give a valid local base branch");
  const text = server.scrub(caller, input.text);
  if (
    (branch !== undefined && server.scrub(caller, branch) !== branch) ||
    (baseBranch !== undefined && server.scrub(caller, baseBranch) !== baseBranch)
  ) {
    throw new MethodError("invalid_input", "Give a different branch name");
  }
  const title =
    input.title === undefined
      ? undefined
      : cutString(server.scrub(caller, input.title), maxTitleLength);
  countStart(server, caller, data);
  if (!settings) throw new MethodError(errorCode.notFound, "No project has that id");
  server.adapter(agent);
  const mode = startMode(server, agent, ceiling, input.mode);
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
  activeSender(from);
  if (title !== undefined) server.rename({ session: id, title });
  let delivery: { sent: true } | { sent: false; code: string; message: string };
  try {
    await server.send({ session: id, text, ...from });
    delivery = { sent: true };
  } catch (error) {
    if (!(error instanceof MethodError)) throw error;
    delivery = {
      sent: false,
      code: error.code,
      message: cutString(
        server.scrub(caller, toolMessage("session_start", error)).replace(/\p{Cc}/gu, " "),
        800,
      ),
    };
  }
  const child = server.session(id).data;
  return {
    session: {
      id,
      title: child.title,
      project,
      agent,
      mode,
      model: child.model,
      state: child.state,
      worktree: child.worktree?.branch ?? null,
    },
    ...delivery,
    note: "This session belongs to the user. You learn its progress only through session_read and session_wait.",
  };
}

export const sessionTools = [
  tool({
    name: "agent_list",
    title: "List agents or models",
    description:
      "List agents on this machine with availability, permission modes and capabilities. Give an agent id to list its models and thinking levels.",
    input: z.strictObject({ agent: agentIdSchema.optional() }),
    async run(server, _, { agent }) {
      if (agent === undefined) {
        const { agents } = await server.agents();
        const result = fitText(maxAgentTextLength, (size) => ({
          agents: agents.map(
            ({ id, name, state, message, permissionModes, tools, capabilities }) => ({
              id,
              name: cutString(name, size),
              state,
              message: message === null ? null : cutString(message, size),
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
          id,
          name,
          default: preferred,
          thinkingLevels: thinkingLevels.map((level) => level.id),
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
    run(server, _, { offset = 0 }) {
      return pageFrom(
        server.projects.list(),
        offset,
        ({ id, name, path, trust }) => {
          const short = cutString(path, 200);
          return { id, name, path: short, ...(short !== path && { pathCut: true }), trust };
        },
        (projects, next) => ({ projects, next }),
      );
    },
  }),
  tool({
    name: "session_start",
    title: "Start a session",
    description:
      "Start a top-level session for the user with a first message. Defaults to your project, agent and at most your permissions. Returns the session and whether the message was sent. Read or wait for progress.",
    input: startInput,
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
        throw new MethodError(errorCode.notFound, "No project has that id");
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
];
