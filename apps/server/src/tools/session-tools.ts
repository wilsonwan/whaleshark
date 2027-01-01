import {
  serverIdSchema,
  agentIdSchema,
  deliveries,
  maxMachineNameLength,
  maxTitleInputLength,
  maxMessageLength,
  legacyAttachmentLimits,
  maxAttachmentNameLength,
  maxQueueEntryIdLength,
  queueEntryIdSchema,
  readAwaySession,
  requestIdSchema,
  maxRequestIdLength,
  maxOptions,
  maxOptionLabelLength,
  maxWrittenLength,
  maxQuestions,
  maxSessionQueue,
  maxSnoozeMs,
  untilWoken,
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
  type ImageMediaType,
  type ParsedParams,
  type Result,
  maxArchivedPageSessions,
  type PermissionMode,
  type PullRequestSummary,
  type Attachment,
  type Forwarded,
  type StartedSuggestion,
} from "@whaleshark/protocol";
import { takenKinds, type AdapterCapabilities } from "../adapter.ts";
import { z } from "zod";
import { SettingsError, type Settings, type SettingsResult } from "../settings.ts";
import { chooseMode } from "../agent-modes.ts";
import { cutString } from "../item-size.ts";
import { ScheduleLimitError } from "../schedules/limits.ts";
import { MethodError } from "../method-error.ts";
import { missionLink } from "../missions/link.ts";
import type { Files } from "../files-methods.ts";
import type { Missions } from "../missions/missions.ts";
import type { Projects } from "../projects.ts";
import { CopyError, type Attachments } from "../attachments/attachments.ts";
import {
  ActionError,
  ListingError,
  SessionLimitError,
  activeSender,
  maxForwardedMessageLength,
  sender,
  type SentBy,
  type Sessions,
} from "../sessions.ts";
import {
  defineTool,
  encodedBytes,
  maxResultBytes,
  textInput,
  type ToolEntry,
  type ToolOutcome,
  type ToolSessions,
} from "./catalogue.ts";
import {
  encode,
  decode,
  fitText,
  pageFrom,
  readSession,
  searchSessions,
  summary,
  waitForSessions,
} from "./session-results.ts";

export interface ConversationMethods {
  mcpList?: () => import("../mcp/list.ts").McpList;
  schedules: Pick<
    NonNullable<Sessions["schedules"]>,
    "create" | "update" | "visible" | "delete" | "runNow"
  >;
  attachments: Pick<Attachments, "copy" | "check" | "discard" | "again">;
  missions: Missions;
  readPieces: Files["readPieces"];
  pin(params: ParsedParams<"sessions.pin"> & SentBy): Result<"sessions.pin">;
  snooze(params: ParsedParams<"sessions.snooze"> & SentBy): Result<"sessions.snooze">;
  archive(params: ParsedParams<"sessions.archive"> & SentBy): Promise<Result<"sessions.archive">>;
  setModel(
    params: ParsedParams<"sessions.setModel"> & SentBy,
  ): Promise<Result<"sessions.setModel">>;
  queue(params: ParsedParams<"sessions.queue"> & SentBy): Result<"sessions.queue">;
  unqueue(params: ParsedParams<"sessions.unqueue"> & SentBy): Result<"sessions.unqueue">;
  stop(params: ParsedParams<"sessions.stop"> & SentBy): Promise<Result<"sessions.stop">>;
  answer(
    params: ParsedParams<"sessions.answer"> & SentBy & { mayAnswer?: true },
  ): Result<"sessions.answer">;
  projects: Pick<Projects, "get" | "list" | "worktreeSettings">;
  agents(): Promise<Result<"agents.list">>;
  agentBlock?: (target: { project: string; agent: string }) => string | undefined;
  models(params: ParsedParams<"agents.models">): Promise<Result<"agents.models">>;
  start(params: ParsedParams<"sessions.start"> & SentBy): Promise<Result<"sessions.start">>;
  send(
    params: ParsedParams<"sessions.send"> & SentBy,
  ): Result<"sessions.send"> | Promise<Result<"sessions.send">>;
  rename(params: ParsedParams<"sessions.rename">): Result<"sessions.rename">;
  readSettings(from: SentBy, names?: string[]): ReturnType<Settings["read"]>;
  updateSettings(
    from: SentBy,
    values: ParsedParams<"settings.update">,
  ): SettingsResult | Promise<SettingsResult>;
}

/** The start was given to this computer. `settled` is called when it began or did not. */
export interface AtHome {
  settled: () => void;
}

/** The computers that the agents of this one may use. */
export interface ToolComputers {
  nameOf?(computer: string): string | undefined;
  /** Undefined for a call about this computer. */
  take(
    tool: string,
    caller: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<ToolOutcome | AtHome> | undefined;
  list(caller: string, signal: AbortSignal): Promise<ToolOutcome>;
  /** The subagents of a session on other computers, the latest first. */
  childrenOf(starter: string): {
    id: string;
    computer: string;
    title: string;
    state: string;
    pullRequest?: Pick<PullRequestSummary, "number" | "state">;
  }[];
}

export type Conversation = ConversationMethods &
  ReturnType<Sessions["conversation"]> & { computers?: ToolComputers | undefined };

export const projectIdHint = "No project has that id. Use project_list to find the project id.";

function toolMessage(name: string, error: MethodError): string {
  if (name.startsWith("schedule_")) {
    if (error.code === errorCode.limitReached)
      return (
        error.message +
        (!(error instanceof ActionError)
          ? ". Delete one you made with schedule_delete or ask the user to remove one."
          : ". Start from a session closer to the top.")
      );
    if (error.code === errorCode.notFound) return "No such automation";
    if (error.code === errorCode.busy)
      return "Wait for the run to start and allow 60 seconds between manual runs";
    if (
      error.code === errorCode.notAllowed ||
      (error instanceof ScheduleLimitError && error.code === "invalid_input")
    )
      return error.message;
  }
  if (name === "session_move_to_worktree" || name === "worktree_list") return error.message;
  if (name.startsWith("mission_") && name !== "mission_start_session") return error.message;
  if (
    error instanceof SettingsError ||
    error instanceof ActionError ||
    error instanceof CopyError ||
    (error.code === "invalid_input" &&
      (name === "session_wait" || name === "session_search" || name === "subagent_read"))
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
      if (name === "session_list") return projectIdHint;
      if (name === "session_start" || name === "subagent_start" || name === "mission_start_session")
        return "The project or worktree base was not found";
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
      return "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.";
    default:
      return "The action could not be completed";
  }
}

/** The key of a picture that the agent gets beside a result. */
export const picture = Symbol("picture");

export interface ShownPicture {
  /** In base64. */
  data: string;
  mediaType: ImageMediaType;
}

export function tool<Input, Output>(entry: {
  name: string;
  title: string;
  description: string;
  input: z.ZodType<Input>;
  area?: "subagents" | "settings" | "schedules" | "projects";
  askFirst?: boolean;
  asksPerson?: boolean;
  needsTurn?: boolean;
  /** Throws when the session may not call it, also for another computer. */
  mayCall?: (server: Conversation, caller: string) => void;
  /** Takes the computer in its input itself. */
  choosesComputer?: boolean;
  run: (
    server: Conversation,
    caller: string,
    input: Input,
    signal: AbortSignal,
    logDetail: (detail: string) => void,
    started: number,
    sessions: ToolSessions,
  ) => Output | Promise<Output>;
}): ToolEntry {
  return defineTool({
    ...entry,
    area: entry.area ?? "sessions",
    ...(entry.area === "subagents" && {
      invalidInput: "invalid_input: The input does not fit this subagent tool",
    }),
    core: false,
    askFirst: entry.askFirst ?? false,
    needsTurn: entry.needsTurn ?? false,
    ...(entry.area === "settings" && {
      invalidInput: "invalid_input: The input does not fit this settings tool",
    }),
    async run({
      conversation: server,
      sessions,
      session,
      input: given,
      signal,
      logDetail,
      started,
    }) {
      if (!server) throw new Error("Session tools need the conversation methods");
      let input = given;
      let atHome: AtHome | undefined;
      let target: string | undefined;
      const resolved = (id: string) => {
        target ??= id;
        logDetail?.(id);
      };
      try {
        activeSender({ [sender]: { session, signal } });
        entry.mayCall?.(server, session);
        const away = entry.choosesComputer
          ? undefined
          : server.computers?.take(entry.name, session, input, signal);
        const outcome = away && (await away);
        if (outcome && !("settled" in outcome)) return outcome;
        if (outcome) {
          atHome = outcome;
          input = { ...input, computer: undefined };
        }
        if (
          input &&
          typeof input === "object" &&
          "computer" in input &&
          input.computer !== undefined &&
          !entry.choosesComputer
        )
          throw new ActionError(errorCode.unsupported, "No other computer can be used from here");
        if (
          input &&
          typeof input === "object" &&
          "session" in input &&
          typeof input.session === "string"
        ) {
          checkValues(server, session, [input.session]);
          const row = server.session(input.session);
          refuseElsewhere(server, session, [row.id]);
          resolved(row.id);
          if (entry.area === "subagents" && row.data.parent !== session)
            throw new ActionError(
              errorCode.notAllowed,
              entry.name === "subagent_read"
                ? "You can read only your own subagents here; session_read reads any session"
                : "You can act only on your own subagents here",
            );
          if (entry.askFirst && entry.name !== "session_send" && entry.name !== "subagent_send")
            server.checkMode(session, input.session);
        }
        const result = await entry.run(
          server,
          session,
          input,
          signal,
          resolved,
          started ?? server.clock.now(),
          sessions,
        );
        const text = JSON.stringify(atHome ? { ...result, computer: "this one" } : result);
        const shown = (result as { [picture]?: ShownPicture } | undefined)?.[picture];
        return { text, ...(shown && { picture: shown.data, pictureType: shown.mediaType }) };
      } catch (error) {
        if (!(error instanceof MethodError)) {
          server.fail(error);
          throw error;
        }
        const { code, message } = failure(server, session, target, entry.name, error);
        if (error instanceof ScheduleLimitError) logDetail?.(server.scrub(session, error.limit));
        else if (
          target ||
          (entry.area === "schedules" && code === errorCode.busy) ||
          entry.name === "session_move_to_worktree" ||
          entry.name === "worktree_list" ||
          entry.area === "subagents" ||
          error instanceof CopyError ||
          code === errorCode.limitReached ||
          code === errorCode.tooManySessions
        )
          logDetail?.(
            entry.area === "subagents"
              ? [target, code, code === errorCode.limitReached ? message : ""]
                  .filter(Boolean)
                  .join(" ")
              : target
                ? target + " " + message
                : message,
          );
        return {
          error: `${code}: ${message}`,
          code:
            code === "invalid_input"
              ? errorCode.invalidParams
              : Object.values(errorCode).find((value) => value === code),
        };
      } finally {
        atHome?.settled();
      }
    },
  });
}

function scrub(server: Conversation, caller: string, target: string | undefined, value: string) {
  return server.scrub(caller, target ? server.scrub(target, value) : value);
}

export function checkValues(
  server: Pick<Conversation, "scrub">,
  caller: string,
  values: (string | null | undefined)[],
) {
  if (values.some((value) => value != null && server.scrub(caller, value) !== value))
    throw new ActionError("invalid_input", "Give a different identifier or choice");
}

/** A session of a project reaches no session of another one. */
function refuseElsewhere(
  { missions }: Pick<Conversation, "missions">,
  caller: string,
  sessions: readonly string[],
) {
  if (sessions.some((one) => missions.isElsewhere(caller, one)))
    throw new ActionError(
      errorCode.notAllowed,
      "This session belongs to another project. The coordinator of your project can write to that project with mission_message, if the person wants that",
    );
}

/** Room for 20 names and ids, within what one tool answers. */
const maxListingLength = 2600;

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
    error instanceof ListingError ? maxListingLength : 800,
  );
  return { code, message };
}

const id = textInput(maxEntityIdLength);
const paths = z
  .array(z.string().min(1).max(4096))
  .min(1)
  .max(legacyAttachmentLimits.count)
  .optional();
const titleInput = sessionTitleSchema.meta({ maxLength: maxTitleInputLength }).optional();
export const branchName = (bytes: number) =>
  z
    .string()
    .min(1)
    .max(bytes)
    .superRefine((value, context) => {
      if (Buffer.byteLength(value) > bytes)
        context.addIssue({ code: "too_big", origin: "string", maximum: bytes, inclusive: true });
    });
export const computerInput = textInput(maxMachineNameLength).optional();
const startInput = z.strictObject({
  computer: computerInput,
  text: textInput(maxForwardedMessageLength).regex(/\S/u),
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

export type StartInput = z.output<typeof startInput>;

const ownedByUser = "This session belongs to the user.";
export const notReportedNote = `${ownedByUser} You learn its progress only through session_read and session_wait.`;
export const reportedNote = `${ownedByUser} The result of each turn that you start there arrives as a message by itself, also when it fails or is stopped. Do not wait or poll.`;
const noticeNote = `${ownedByUser} It has fewer permissions than you, so the end of a turn that you start there shows as a notice and does not wake you. Use session_read or session_wait if you need the result.`;
const othersTurnNote =
  "You did not start this turn, so its result does not come to you. Use session_read or session_wait.";

function startedNote(server: Pick<Conversation, "reportsBack">, caller: string, session: string) {
  switch (server.reportsBack(caller, session)) {
    case "message":
      return reportedNote;
    case "notice":
      return noticeNote;
    case undefined:
      return notReportedNote;
  }
}

/** Undefined where the caller did not start the session, or its computer cannot hear of the turn. */
function sentNote(server: Conversation, caller: string, session: string, isSteered: boolean) {
  if (!server.reportsBack(caller, session)) return undefined;
  return isSteered && !server.starterTurn(session)?.runs
    ? othersTurnNote
    : startedNote(server, caller, session);
}

export const noScheduleMode = "no permission mode at or below the one that made it";

export function startMode(
  server: Pick<Conversation, "modes">,
  agent: string,
  ceiling: PermissionMode,
  requested?: PermissionMode,
  source: "tool" | "schedule" = "tool",
) {
  const below = (mode: PermissionMode) =>
    permissionModes.indexOf(mode) <= permissionModes.indexOf(ceiling);
  if (source === "schedule" && requested && !below(requested)) requested = undefined;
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
  if (source === "schedule" && offered.length === 0)
    throw new ActionError(errorCode.notAllowed, noScheduleMode);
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

export function checkDepth(server: Pick<Conversation, "depth">, caller: string) {
  if (server.depth(caller) >= 4)
    throw new SessionLimitError(
      errorCode.limitReached,
      "A session can be started at most 4 levels deep",
    );
}

export function countStart(
  server: Pick<Conversation, "depth" | "starts" | "clock">,
  caller: string,
) {
  checkDepth(server, caller);
  const now = server.clock.now();
  const since = now - 3_600_000;
  for (const [id, times] of server.starts) {
    if (times.at(-1)! <= since) server.starts.delete(id);
  }
  const recent = (server.starts.get(caller) ?? []).filter((at) => at > since);
  if (recent.length >= 10)
    throw new SessionLimitError(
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
    server.attachments.check(ids, agent, takenKinds(server.adapter(agent)));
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

/** What the coordinator of a project passes on of the person. */
export interface PassedOn {
  files: readonly Attachment[];
  forwarded: Forwarded;
}

export type StoredFiles = Pick<Conversation["attachments"], "again" | "discard">;

/** Sends stored files once more. A copy that is not on a message in the end goes. */
export async function withPassedFiles<T>(
  server: { attachments: StoredFiles },
  from: SentBy,
  files: readonly Attachment[] | undefined,
  takes: AdapterCapabilities,
  copies: boolean,
  run: (ids: string[] | undefined) => T | Promise<T>,
): Promise<T> {
  activeSender(from);
  if (!files?.length) return run(undefined);
  const ids = server.attachments.again(files, takes, copies);
  try {
    return await run(ids);
  } finally {
    const known = new Set(files.map(({ id }) => id));
    server.attachments.discard(ids.filter((id) => !known.has(id)));
  }
}

function refusedStart(code: string) {
  return (
    code === errorCode.limitReached ||
    code === errorCode.tooManySessions ||
    code === errorCode.gitBusy ||
    code === "busy"
  );
}

export function resolveWorktree(
  server: Pick<Conversation, "projects">,
  project: string,
  input: {
    worktree?: boolean | undefined;
    baseBranch?: string | undefined;
    branch?: string | undefined;
  },
  child = false,
) {
  const { baseBranch, branch } = input;
  const settings = server.projects.get(project) && server.projects.worktreeSettings(project);
  const worktree = input.worktree ?? (!child && settings?.worktreeByDefault);
  if (!worktree && (branch !== undefined || baseBranch !== undefined)) {
    throw new ActionError("invalid_input", "A branch or base branch needs a new worktree");
  }
  const base =
    baseBranch === undefined
      ? (settings?.defaultBase ?? { kind: "current" as const })
      : { kind: "local" as const, branch: baseBranch };
  if (!worktreeBaseSchema.safeParse(base).success)
    throw new ActionError("invalid_input", "Give a valid local base branch");
  return { settings, worktree, base };
}

export async function startSession(
  server: Conversation,
  caller: string,
  input: StartInput,
  signal: AbortSignal,
  logDetail: (id: string) => void,
  started: number,
  {
    child = false,
    place,
    passed,
    suggestion,
    wakeMe,
  }: {
    child?: boolean;
    place?: ReturnType<Missions["reserve"]>;
    passed?: PassedOn | undefined;
    suggestion?: StartedSuggestion | undefined;
    wakeMe?: boolean | undefined;
  } = {},
) {
  const from: SentBy = {
    [sender]: {
      session: caller,
      signal,
      started: logDetail,
      ...(passed && { forwarded: passed.forwarded }),
      ...(suggestion && { suggestion }),
    },
  };
  activeSender(from);
  const { data, mode: ceiling } = server.session(caller);
  const project = input.project ?? data.project;
  const agent = input.agent ?? data.agent;
  const { model, thinkingLevel, baseBranch, branch } = input;
  checkValues(server, caller, [input.project, input.agent, model, thinkingLevel, input.mode]);
  const { settings, worktree, base } = resolveWorktree(server, project, input, child);
  const text = server.forwarded(caller, input.text, passed && maxMessageLength);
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
  if (place || readAwaySession(caller)?.role === "from") checkDepth(server, caller);
  else if (!child) countStart(server, caller);
  if (!settings) throw new ActionError(errorCode.notFound, projectIdHint);
  const blocked = server.agentBlock?.({ agent, project });
  if (blocked) throw new ActionError(errorCode.agentUnavailable, blocked);
  server.adapter(agent);
  server.checkMode(caller, caller);
  const mode = startMode(server, agent, ceiling, input.mode);
  const ticket = child ? server.reserveChild(caller, signal) : undefined;
  from[sender].childStart = ticket?.start;
  if (child) from[sender].ceiling = ceiling;
  from[sender].check = () => {
    ticket?.check();
    if (child)
      checkValues(server, caller, [
        agent,
        model,
        thinkingLevel,
        baseBranch,
        branch,
        ...(input.attachments ?? []),
      ]);
    server.checkMessage(caller, { mode });
  };
  let creating = false;
  try {
    const begin = async (
      attachments: string[] | undefined,
      sending: (session: string) => void = () => {},
    ) => {
      creating = true;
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
        ...(place && { [missionLink]: place.link }),
      });
      from[sender].check = () => {
        ticket?.check();
        server.checkMessage(caller, { session: id }, from[sender].ceiling);
      };
      let delivery: { sent: true } | { sent: false; code: string; message: string };
      try {
        activeSender(from);
        if (title !== undefined)
          server.rename({
            session: id,
            title: cutString(server.scrub(caller, title), maxTitleLength),
          });
        activeSender(from);
        sending(id);
        if (place)
          from[sender].accepted = () => server.missions.noteThread(caller, id, "started", wakeMe);
        await server.send({
          session: id,
          text,
          attachments,
          ...(passed && attachments && { again: true }),
          ...from,
        });
        delivery = { sent: true };
      } catch (error) {
        if (!(error instanceof MethodError) || signal.aborted) throw error;
        delivery = { sent: false, ...failure(server, caller, id, "session_start", error) };
        if (!refusedStart(delivery.code)) ticket?.failed();
        logDetail(
          child ? id + " " + delivery.code : id + " " + delivery.code + " " + delivery.message,
        );
      }
      const created = server.session(id).data;
      const clean = (text: string) => scrub(server, caller, id, text);
      return {
        session: {
          id,
          title: clean(created.title),
          project,
          agent: clean(agent),
          mode,
          model: created.model == null ? created.model : clean(created.model),
          state: created.state,
          worktree: created.worktree ? clean(created.worktree.branch) : null,
        },
        ...delivery,
        note: child
          ? "A started turn’s result will arrive without waiting or polling."
          : place
            ? "You are woken when there is news. Do not wait or poll."
            : startedNote(server, caller, id),
      };
    };
    if (passed)
      return await withPassedFiles(
        server,
        from,
        passed.files,
        takenKinds(server.adapter(agent)),
        false,
        begin,
      );
    return await withFiles(server, from, agent, input.attachments, started, undefined, begin);
  } catch (error) {
    if (
      creating &&
      !signal.aborted &&
      !from[sender].delivery &&
      !(error instanceof MethodError && refusedStart(error.code))
    )
      ticket?.failed();
    throw error;
  } finally {
    ticket?.release();
  }
}

const sendInput = z
  .strictObject({
    session: id,
    text: textInput(maxForwardedMessageLength, 0),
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
  const child = server.session(session).data.parent === caller;
  if (session === caller)
    throw new ActionError("invalid_input", "You cannot send a message to your own session");
  const from: SentBy = {
    [sender]: {
      session: caller,
      signal,
      ceiling: child ? server.session(caller).mode : undefined,
      check: () => {
        if (child) {
          checkValues(server, caller, input.attachments ?? []);
          checkValues(server, session, [session, ...(input.attachments ?? [])]);
        }
        server.checkMessage(caller, { session }, from[sender].ceiling);
      },
      accepted: () => server.missions.noteThread(caller, session, "sent"),
    },
  };
  return withFiles(
    server,
    from,
    server.session(session).data.agent,
    input.attachments,
    started,
    session,
    async (attachments, sending) => {
      const text = server.forwarded(caller, child ? server.scrub(session, input.text) : input.text);
      sending(session);
      await server.send({ session, delivery, text, attachments, ...from });
      const sent = from[sender].delivery!;
      const note = sentNote(server, caller, session, sent.delivery === "steered");
      return { ...sent, ...(note && { note }) };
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
    .or(z.literal("manual").meta({ maxLength: 6 }))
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
        until:
          snoozeMinutes === "manual"
            ? untilWoken
            : snoozeMinutes === 0
              ? null
              : server.clock.now() + 60_000 * snoozeMinutes,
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
      "List agents enabled for your project, with availability, permission modes and capabilities. Give a destination project from project_list to check another folder, or a computer for its agents. Give an agent id to list its models and thinking levels.",
    input: z.strictObject({
      agent: agentIdSchema.optional(),
      project: id.optional(),
      computer: computerInput,
    }),
    async run(server, caller, { agent, project }) {
      if (project !== undefined && !server.projects.get(project))
        throw new ActionError(errorCode.notFound, projectIdHint);
      const destination = project ?? server.session(caller).data.project;
      const clean = (value: string) => server.scrub(caller, value);
      const reason = (id: string) => server.agentBlock?.({ project: destination, agent: id });
      if (agent === undefined) {
        const listed = await server.agents();
        const agents = listed.agents.filter(({ id }) => !reason(id));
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
      const blocked = reason(agent);
      if (blocked) throw new ActionError(errorCode.agentUnavailable, blocked);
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
  defineTool({
    name: "computer_list",
    title: "List the user’s other computers",
    description:
      "List the user’s other computers that you may use, with whether each can be reached, your projects it has, its agents and how busy it is. Give a computer to session_start or subagent_start to work there, or any for the one with the most room if the user allows it. The session tools then take the ids of its sessions as usual.",
    area: "sessions",
    input: z.strictObject({}),
    core: false,
    askFirst: false,
    needsTurn: false,
    run: ({ conversation: server, session, signal }) =>
      server?.computers?.list(session, signal) ?? { text: JSON.stringify({ computers: [] }) },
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
      "Start a top-level session for the user with a first message and optional attachments by absolute path. Defaults to your project, agent and at most your permissions. With a computer from computer_list it runs there, from your pushed branch or baseBranch; commits you did not push are not copied. Returns the session and whether the message was sent. The result of a turn that you start there arrives as a message by itself, as the note says, so do not wait or poll.",
    input: startInput,
    askFirst: true,
    mayCall: (server, caller) => server.missions.refuseStart(caller),
    run: (server, caller, input, signal, log, started) =>
      startSession(server, caller, input, signal, log, started),
  }),
  tool({
    name: "session_list",
    title: "List sessions",
    description:
      "List unarchived sessions by latest activity. Filter by project, states or startedByMe, or give another computer. Pass next as offset for another page.",
    input: z.strictObject({
      computer: computerInput,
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
        throw new ActionError(errorCode.notFound, projectIdHint);
      const rows = server
        .active()
        .filter(
          ({ id, data }) =>
            !server.missions.isElsewhere(caller, id) &&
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
      "Find sessions by words in the title and project name, including archived sessions, here or on the given computer. Pass next as cursor for more, even after an empty page.",
    input: z.strictObject({
      computer: computerInput,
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
      "Wait up to 60 seconds for any named session other than your own to leave working. Returns all their states, open requests and latest agent messages. Not needed for a session whose result comes to you by itself.",
    input: z.strictObject({
      sessions: z
        .array(id)
        .min(1)
        .max(8)
        .refine((ids) => new Set(ids).size === ids.length)
        .meta({ uniqueItems: true }),
      timeoutMs: z.int().min(1000).max(60_000).optional(),
    }),
    run(server, caller, { sessions, timeoutMs = 30_000 }, signal) {
      refuseElsewhere(server, caller, sessions);
      return waitForSessions(server, caller, sessions, timeoutMs, signal);
    },
  }),
  tool({
    name: "session_send",
    title: "Send a message to another session",
    description:
      "Start a turn, queue a follow-up (the default during a turn), or steer a running agent. Attach up to ten files by absolute path. Returns delivery and any queue entry id. For a session that you started, the note says how its result comes back.",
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
      "Set a title, pin, snooze (snoozeMinutes: 'manual' for no timer, zero to wake), or archive, in that order. Returns the changes applied before any failure.",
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
    title: "Answer a session question",
    description:
      "By default you can answer only sessions you started directly. Answer ordinary questions in order with chosen option labels and optional written text, or dismiss with null. Only a person can answer approvals, secrets, trust and person-only questions.",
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
            written: written === null ? null : server.forwarded(caller, written, maxWrittenLength),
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
  tool({
    name: "session_propose_move",
    title: "Suggest another computer",
    description:
      "Suggest moving this session to another computer. Optionally give an id from computer_list. Only the user can choose the destination and approve a move. Finish your answer normally without waiting for a decision.",
    needsTurn: true,
    choosesComputer: true,
    input: z.strictObject({
      computer: serverIdSchema.max(36).optional(),
      reason: textInput(500).regex(/\S/u),
    }),
    run(server, caller, { computer, reason }, signal) {
      if (computer && !server.computers?.nameOf?.(computer))
        throw new ActionError("invalid_input", "Choose a computer id from computer_list");
      return server.proposeMove(caller, server.scrub(caller, reason.trim()), computer, signal);
    },
  }),
  tool({
    name: "session_move_to_worktree",
    title: "Move work into a worktree",
    description:
      "Request a new branch and worktree for this session’s uncommitted work. Finish this turn normally and check the notice before relying on the move. A new request replaces the previous one.",
    askFirst: true,
    needsTurn: true,
    input: z.strictObject({
      branch: branchName(maxBranchNameBytes).optional(),
      hint: textInput(500, 0).optional(),
    }),
    run(server, caller, { branch, hint }, signal, _log, started) {
      checkValues(server, caller, [branch]);
      return server.requestMove(
        {
          session: caller,
          branch,
          hint: hint === undefined ? undefined : server.scrub(caller, hint),
        },
        signal,
        started,
      );
    },
  }),
  tool({
    name: "worktree_list",
    title: "List a project’s worktrees",
    description:
      "List worktrees made by Whaleshark, including archived sessions and missing or removed worktrees. Defaults to your project. Pass next as cursor to continue.",
    askFirst: false,
    needsTurn: false,
    input: z.strictObject({ project: id.optional(), cursor: textInput(200).optional() }),
    run(server, caller, { project = server.session(caller).data.project, cursor }) {
      if (!server.projects.get(project)) throw new ActionError(errorCode.notFound, projectIdHint);
      const before = cursor === undefined ? undefined : decode(cursor);
      if (typeof before === "number" || (before && !z.uuid().safeParse(before.id).success))
        throw new ActionError("invalid_input", "The worktree cursor is invalid");
      const rows = server.listWorktrees(project, before);
      const worktrees = [];
      let next: string | null = null;
      for (const { id, session, title, branch, state, folder, created } of rows) {
        if (worktrees.length === 20) break;
        const clean = (text: string) =>
          scrub(server, caller, session ?? undefined, text).replace(/\p{Cc}/gu, " ");
        const path = clean(folder);
        const short = cutString(path, 200);
        const entry = {
          session,
          title: cutString(clean(title), 100),
          branch: cutString(clean(branch), 255),
          state,
          folder: short,
          ...(short !== path && { folderCut: true }),
          created,
        };
        const after = encode({ at: created, id });
        if (encodedBytes({ worktrees: [...worktrees, entry], next: after }) > maxResultBytes) break;
        next = after;
        worktrees.push(entry);
      }
      return { worktrees, next: worktrees.length === rows.length ? null : next };
    },
  }),
];

export const subagentTools = [
  tool({
    name: "subagent_start",
    area: "subagents",
    title: "Start a subagent",
    description:
      "Start a subagent in your project with your permissions or less. It shares your folder unless you request a worktree. With a computer from computer_list it runs there, from your pushed branch or baseBranch; commits you did not push are not copied. Its result arrives as a message. See agent_list for agents and models.",
    askFirst: true,
    input: startInput.omit({ project: true }),
    run: (server, caller, input, signal, log, started) =>
      startSession(server, caller, input, signal, log, started, { child: true }),
  }),
  tool({
    name: "subagent_read",
    area: "subagents",
    title: "Read your subagents",
    description:
      "List your direct subagents including archived ones. Pass next as cursor for more. Give a session to read its timeline. When older is true, pass the first seq as before, or next for an empty page.",
    input: z
      .strictObject({
        session: id.optional(),
        cursor: id.optional(),
        before: z.int().positive().optional(),
        itemChars: z.int().min(200).max(4000).optional(),
      })
      .refine(({ session, cursor, before, itemChars }) =>
        session === undefined
          ? before === undefined && itemChars === undefined
          : cursor === undefined,
      ),
    run(server, caller, { session, cursor, before, itemChars = 1000 }) {
      if (session) return readSession(server, caller, session, before, itemChars);
      const place = cursor === undefined ? undefined : decode(cursor);
      if (typeof place === "number" || (place && !z.uuid().safeParse(place.id).success))
        throw new ActionError("invalid_input", "The subagent cursor is invalid");
      const rows = server.children(caller, place);
      const away = place ? [] : (server.computers?.childrenOf(caller) ?? []);
      const onOthers = away.length ? { onOtherComputers: away } : {};
      const sessions = [];
      let next: string | null = null;
      for (const row of rows) {
        const child = server.session(row.id);
        const found = { ...summary(server, caller, child), archivedAt: child.data.archivedAt };
        const after = encode(row);
        if (
          encodedBytes({ sessions: [...sessions, found], next: after, ...onOthers }) >
          maxResultBytes
        )
          return { sessions, next, ...onOthers };
        sessions.push(found);
        next = after;
      }
      return { ...onOthers, sessions, next: rows.length === maxArchivedPageSessions ? next : null };
    },
  }),
  tool({
    name: "subagent_send",
    area: "subagents",
    title: "Send a message to a subagent",
    description:
      "Start another turn, queue a follow-up or steer one of your direct subagents. Attach up to ten files by absolute path.",
    askFirst: true,
    input: sendInput,
    run: sendMessage,
  }),
  tool({
    name: "subagent_stop",
    area: "subagents",
    title: "Stop a subagent",
    description:
      "Stop a direct subagent and its running descendants. Returns the sessions stopped and the number omitted.",
    askFirst: true,
    input: z.strictObject({ session: id }),
    async run(server, caller, { session }, signal) {
      const from = action(server, caller, session, signal);
      const stopped: string[] = [];
      from[sender].stopped = stopped;
      await server.stop({ session, ...from });
      const sessions = stopped
        .slice(0, 50)
        .map((id) => ({ id, state: server.session(id).data.state }));
      while (encodedBytes({ sessions, omitted: stopped.length - sessions.length }) > maxResultBytes)
        sessions.pop();
      return { sessions, omitted: stopped.length - sessions.length };
    },
  }),
];
