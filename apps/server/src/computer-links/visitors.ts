import {
  awaySessionId,
  maxBaseNameBytes,
  permissionModes,
  readAwaySession,
  sessionTitleSchema,
  type PermissionMode,
  type SessionEntity,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import type { StoredProject } from "../projects.ts";
import type { AwayCaller } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { branchName, sessionTools, type Conversation } from "../tools/session-tools.ts";
import type { AwayStore } from "./away-store.ts";
import type { Described } from "./describe.ts";
import type { ToolCall, ToolEntry, ToolOutcome, ToolSessions } from "../tools/catalogue.ts";
import {
  claimSchema,
  isSamePull,
  maxAskedAtOnce,
  maxReportLength,
  type Claim,
  type News,
} from "./wire.ts";

/** The session tools that another computer may use here. */
export const visitorTools = [
  "agent_list",
  "session_list",
  "session_search",
  "session_read",
  "session_wait",
  "session_send",
  "session_stop",
  "session_queue",
  "session_unqueue",
  "session_answer",
] as const;
/** What one computer may start here in an hour, whichever of its sessions ask. */
export const maxStartsPerHour = 60;
const hourMs = 60 * 60_000;
const maxKnownCallers = 1000;

const lowestMode = permissionModes[0];
const highestMode = permissionModes.at(-1)!;
/** How long a session may be busy with something else before it is tried again. */
export const lowerAgainMs = 2000;
export const lower = (one: PermissionMode, other: PermissionMode) =>
  permissionModes.indexOf(one) < permissionModes.indexOf(other) ? one : other;
export const isHigher = (one: PermissionMode, other: PermissionMode) =>
  permissionModes.indexOf(one) > permissionModes.indexOf(other);

export const startSchema = z.strictObject({
  /** What the project has in common on all computers of the person. */
  key: z.string().min(1).max(1000),
  /** A branch of the remote. Without it, the session works in the folder of the project. */
  base: branchName(maxBaseNameBytes).optional(),
  text: z.string(),
  agent: z.string().max(100),
  mode: z.enum(permissionModes).optional(),
  model: z.string().max(200).optional(),
  thinkingLevel: z.string().max(200).optional(),
  title: sessionTitleSchema.optional(),
  branch: z.string().max(1000).optional(),
});

export interface VisitorsOptions {
  store: AwayStore;
  clock: SessionClock;
  log: (line: string) => void;
  conversation: () => Conversation;
  sessions: () => ToolSessions;
  /** The highest mode that the person allows for work of others here. */
  most: () => PermissionMode | undefined;
  /** Whether the agents of a computer may use this one now. */
  isLinked: (computer: string) => boolean;
  projectWith: (key: string) => Promise<StoredProject | undefined>;
  /** The name of the remote that tells which project it is on every computer. */
  remote: (project: StoredProject) => Promise<string | undefined>;
  /** What another computer may know of this one. */
  describe: () => Promise<Described>;
  send: (computer: string, news: News) => void;
  /** Lowers what a caller, or any other computer, started here. False when some of it was busy. */
  lowerStarted: (starter: string | undefined, limit: PermissionMode) => Promise<boolean>;
}

type Refusal = { error: string };

/** Runs the session tools for the agents of other computers, with no more than those may do. */
export class Visitors {
  readonly #options: VisitorsOptions;
  readonly #tools: ReadonlyMap<string, ToolEntry>;
  readonly #claims = new Map<string, Claim>();
  readonly #running = new Map<string, number>();
  readonly #starting = new Map<string, Promise<ToolOutcome>>();
  readonly #starts = new Map<string, number[]>();

  constructor(options: VisitorsOptions) {
    this.#options = options;
    this.#tools = new Map(
      sessionTools
        .filter(({ name }) => (visitorTools as readonly string[]).includes(name))
        .map((entry) => [entry.name, entry]),
    );
  }

  /** A caller that said nothing since this server started has what its message was sent with. */
  caller(id: string): AwayCaller | undefined {
    const away = readAwaySession(id);
    if (away?.role !== "from" || !this.#options.isLinked(away.computer)) return undefined;
    const most = this.#options.most() ?? highestMode;
    const claim = this.#claims.get(id);
    if (!claim) return { mode: most, hops: 0, depth: 0 };
    return { mode: lower(claim.mode, most), hops: claim.hops, depth: claim.depth };
  }

  async run(
    computer: string,
    asked: { tool: string; claim: unknown; input: unknown },
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    const running = this.#running.get(computer) ?? 0;
    if (running >= maxAskedAtOnce)
      return { error: "busy: Too many calls from your computer are running there" };
    this.#running.set(computer, running + 1);
    try {
      return await this.#run(computer, asked, signal);
    } catch (error) {
      if (error instanceof MethodError)
        return { error: `${error.code}: The other computer could not do that` };
      this.#options.log(`A call of the linked computer ${computer} failed: ${String(error)}`);
      return { error: "The tool failed there. Try again later." };
    } finally {
      const left = this.#running.get(computer)! - 1;
      if (left) this.#running.set(computer, left);
      else this.#running.delete(computer);
    }
  }

  async #run(
    computer: string,
    { tool, claim, input }: { tool: string; claim: unknown; input: unknown },
    signal: AbortSignal,
  ): Promise<ToolOutcome> {
    if (tool === "describe") return { text: JSON.stringify(await this.#options.describe()) };
    const { visitor, lowered, startId } = this.#remember(computer, claim);
    const key = visitor + ":" + startId;
    if (tool === "start") {
      const starting = Promise.resolve(lowered).then(() =>
        this.#start(computer, visitor, input, signal, startId),
      );
      if (!startId) return starting;
      this.#starting.set(key, starting);
      try {
        return await starting;
      } finally {
        this.#starting.delete(key);
      }
    }
    await lowered;
    if (tool === "start_status" && startId) {
      await Promise.allSettled([this.#starting.get(key)]);
      const session = this.#options.store.sessionForStart(visitor, startId);
      if (!session) return { text: "false" };
      const news = this.#news(session);
      if (news) this.#options.send(computer, news);
      return { text: "true" };
    }
    const entry = this.#tools.get(tool);
    if (!entry) return { error: "unsupported: That computer does not offer this" };
    const parsed = entry.input.safeParse(input);
    if (!parsed.success || hasFiles(parsed.data))
      return { error: "invalid_input: The input does not fit the tool there" };
    const own = this.#conversation(visitor);
    const isStarter = (target: string) => own.session(target).data.startedBy === visitor;
    const conversation: Conversation = {
      ...own,
      ...(tool === "session_stop" && {
        checkMode: (caller, target) => own.checkMode(caller, isStarter(target) ? visitor : target),
      }),
    };
    return this.#call(entry, visitor, parsed.data, signal, conversation);
  }

  /** Sessions of another computer say what they may do now. */
  modes(computer: string, claims: unknown[]): void {
    for (const claim of claims) this.#remember(computer, claim);
  }

  /** The person chose another limit for the work of others. */
  limitChanged(before: PermissionMode | undefined): void {
    const limit = this.#options.most() ?? highestMode;
    if (isHigher(before ?? highestMode, limit)) void this.#lowerStarted(undefined);
  }

  /** Follows a caller that may do less, or whose last word was forgotten. */
  async #lowerStarted(starter: string | undefined): Promise<void> {
    const { most, lowerStarted, clock } = this.#options;
    const limit = starter === undefined ? most() : this.caller(starter)?.mode;
    if (limit === undefined || (await lowerStarted(starter, limit))) return;
    clock.setTimeout(() => void this.#lowerStarted(starter), lowerAgainMs);
  }

  /** One without a claim that this server understands gets the lowest mode. */
  #remember(
    computer: string,
    given: unknown,
  ): { visitor: string; lowered?: Promise<void>; startId?: string } {
    const parsed = claimSchema.safeParse(given);
    const claim = parsed.data ?? { session: "unknown", mode: lowestMode, hops: 0, depth: 0 };
    const id = awaySessionId({ role: "from", computer, session: claim.session });
    const before = this.#claims.get(id)?.mode ?? highestMode;
    this.#claims.delete(id);
    this.#claims.set(id, claim);
    if (this.#claims.size > maxKnownCallers) this.#claims.delete(this.#claims.keys().next().value!);
    return {
      visitor: id,
      startId: claim.startId,
      ...(isHigher(before, claim.mode) && { lowered: this.#lowerStarted(id) }),
    };
  }

  #conversation(visitor: string, project?: StoredProject, agent = "") {
    const own = this.#options.conversation();
    const mode = () => this.caller(visitor)?.mode ?? lowestMode;
    const self = () => ({
      id: visitor,
      data: { project: project?.id ?? "", agent, parent: null } as unknown as ReturnType<
        Conversation["session"]
      >["data"],
      mode: mode(),
    });
    return {
      ...own,
      session: (id: string) => (id === visitor ? self() : own.session(id)),
      depth: (id: string) =>
        id === visitor ? (this.#claims.get(visitor)?.depth ?? 0) : own.depth(id),
      checkMode: (caller: string, target: string) =>
        target === visitor ? mode() : own.checkMode(caller, target),
      reportsBack: (caller: string, session: string) =>
        this.#claims.get(caller)?.hearsTurns ? own.reportsBack(caller, session) : undefined,
      computers: undefined,
    } satisfies Conversation;
  }

  async #start(
    computer: string,
    visitor: string,
    input: unknown,
    signal: AbortSignal,
    startId: string | undefined,
  ): Promise<ToolOutcome> {
    const parsed = startSchema.safeParse(input);
    if (!parsed.success)
      return { error: "invalid_input: The other computer does not understand this start" };
    const { key, base, ...rest } = parsed.data;
    const refused = this.#countStart(computer);
    if (refused) return refused;
    const project = await this.#options.projectWith(key);
    if (!project)
      return {
        error:
          "not_found: The project is not on that computer. Ask the user to add it there. It is not cloned by itself.",
      };
    const remote = base === undefined ? undefined : await this.#options.remote(project);
    if (base !== undefined && !remote)
      return {
        error: `no_remote: Cannot tell which remote to fetch ${key} from on that computer.`,
      };
    const own = this.#conversation(visitor, project, rest.agent);
    const conversation: Conversation = {
      ...own,
      start: async (params) => {
        const result = await own.start({
          ...params,
          ...(params.worktree &&
            remote &&
            base !== undefined && {
              worktree: {
                ...params.worktree,
                base: { kind: "remote", remote, branch: base, fetch: true },
              },
            }),
        });
        if (startId) this.#options.store.recordVisitorStart(result.session.id, startId);
        return result;
      },
    };
    const entry = sessionTools.find(({ name }) => name === "session_start")!;
    const given = entry.input.safeParse({
      ...rest,
      project: project.id,
      worktree: base !== undefined,
    });
    if (!given.success) return { error: "invalid_input: The input does not fit the tool there" };
    const outcome = await this.#call(entry, visitor, given.data, signal, conversation);
    return "text" in outcome && this.#claims.get(visitor)?.hearsTurns
      ? { ...outcome, text: JSON.stringify({ ...JSON.parse(outcome.text), reportsBack: true }) }
      : outcome;
  }

  #countStart(computer: string): Refusal | undefined {
    const now = this.#options.clock.now();
    const recent = (this.#starts.get(computer) ?? []).filter((at) => at > now - hourMs);
    if (recent.length >= maxStartsPerHour)
      return {
        error: `limit_reached: Your computer started ${maxStartsPerHour} sessions there in the last hour, its most.`,
      };
    this.#starts.set(computer, [...recent, now]);
    return undefined;
  }

  async #call(
    entry: ToolEntry,
    visitor: string,
    input: unknown,
    signal: AbortSignal,
    conversation: Conversation,
  ): Promise<ToolOutcome> {
    const { clock, log, sessions } = this.#options;
    let detail = "";
    const call: ToolCall<unknown> = {
      session: visitor,
      input,
      signal,
      sessions: sessions(),
      conversation,
      logDetail: (text) => {
        detail = text;
      },
      started: clock.now(),
      now: () => clock.now(),
      load: () => {},
    };
    const outcome = await entry.run(call);
    const ending = "error" in outcome ? "error" : "ok";
    log(`Tool call of ${visitor}: ${entry.name}, ${ending}${detail && `: ${detail}`}`);
    return outcome;
  }

  /** What the computer that started a session hears of it, when something about it changed. */
  changed(previous: SessionEntity | undefined, current: SessionEntity): void {
    const starter = starterOf(current);
    if (!starter || !this.#options.isLinked(starter.computer)) return;
    const isArchived = !("removed" in current.data) && current.data.archivedAt != null;
    if (!previous && isArchived) return;
    if (
      previous &&
      markOf(previous) === markOf(current) &&
      (isArchived || isSamePull(pullOf(previous), pullOf(current)))
    )
      return;
    const news = this.#news(current.id);
    if (news) this.#options.send(starter.computer, news);
  }

  /** Every session that a computer started and that is not archived, the latest first. */
  all(computer: string): News[] {
    return this.#options
      .conversation()
      .active()
      .filter(({ data }) => readAwaySession(data.startedBy ?? "")?.computer === computer)
      .flatMap(({ id }) => this.#news(id) ?? []);
  }

  #news(id: string): News | undefined {
    const conversation = this.#options.conversation();
    const { data, mode } = conversation.session(id);
    const starter = readAwaySession(data.startedBy ?? "");
    if (!starter) return undefined;
    const clean = (text: string) => conversation.scrub(id, text);
    const isResting = data.state !== "working" && data.state !== "needs-you";
    const last = isResting ? lastTurn(conversation, id) : {};
    const pull = pullOf({ data });
    return {
      session: id,
      starter: starter.session,
      startId: this.#options.store.visitorStart(id),
      state: data.state,
      title: cutString(clean(data.title), 200),
      agent: data.agent,
      mode,
      hops: conversation.hops(id),
      at: data.lastActivity,
      ...(data.request && { request: { id: data.request.id, kind: data.request.kind } }),
      ...(last.report !== undefined && {
        report: cutString(clean(last.report), maxReportLength + 1),
      }),
      ...(last.error !== undefined && { error: cutString(clean(last.error), 1000) }),
      starterTurn: conversation.starterTurn(id),
      ...(pull && { pull }),
    };
  }
}

const starterOf = ({ data }: SessionEntity) =>
  "removed" in data ? undefined : readAwaySession(data.startedBy ?? "");

const markOf = ({ data }: SessionEntity) =>
  "removed" in data ? "" : JSON.stringify([data.state, data.request?.id, data.lastActivity]);

function pullOf({ data }: Pick<SessionEntity, "data">): News["pull"] {
  if ("removed" in data || !data.pullRequest) return undefined;
  const { number, state } = data.pullRequest;
  return { number, state };
}

const hasFiles = (input: unknown) =>
  typeof input === "object" && input !== null && "attachments" in input && !!input.attachments;

function lastTurn(conversation: Conversation, id: string): { report?: string; error?: string } {
  const { items } = conversation.fetch(id, undefined);
  const newest = [...items].reverse();
  const start = newest.findIndex((item) => item.kind === "user");
  const turn = start < 0 ? newest : newest.slice(0, start);
  const said = turn.find((item) => item.kind === "agent");
  const ended = turn.find((item) => item.kind === "turn-end");
  return {
    ...(said?.kind === "agent" && { report: said.text }),
    ...(ended?.kind === "turn-end" && ended.error !== undefined && { error: ended.error }),
  };
}
