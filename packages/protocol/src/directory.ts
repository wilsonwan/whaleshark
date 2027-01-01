import { windowsShellSchema, windowsShellsSchema } from "./windows-shell.ts";
import { entityIdSchema, linkWordSchema, maxEntityIdLength, missionIdSchema } from "./names.ts";
import { maxAwaySessionLength } from "./away-sessions.ts";
import { moveProposalSchema, sessionMoveSchema } from "./session-move.ts";
import { mcpDirectorySchema } from "./mcp.ts";
import { agentVariablesSchema } from "./agent-variables.ts";
import { agentDetailsSchema } from "./agent-details.ts";
import { agentIdSchema, agentText, maxAgents } from "./agent-identity.ts";
import { savedCommandsSchema, repositoryDefaultsSchema } from "./folder-commands.ts";
import { folderMarkSchema } from "./folder-marks.ts";
import { gitTextRulesSchema, gitTextStyleSchema, projectGitTextSchema } from "./git-text.ts";
import { z } from "zod";
import { titleApiSchema, titleModelSchema } from "./title-api.ts";
import { titleInstructionsSchema } from "./title-instructions.ts";
import { boundedText, jsonObject, safeCount } from "./messages.ts";
import { maxPathLength } from "./paths.ts";
import { maxModeIdLength, projectTrustReadSchema } from "./permissions.ts";
import { maxMachineNameLength, serverIdSchema } from "./server-id.ts";
import { itemIdSchema, requestIdSchema } from "./timeline.ts";

export { maxMachineNameLength, serverIdSchema };

export { agentIdSchema, maxAgentIdLength } from "./agent-identity.ts";

export { entityIdSchema, linkWordSchema, maxEntityIdLength, missionIdSchema };
/** The longest directory epoch, in characters. */
export const maxEpochLength = 100;
export const gitAutoPullStatusSchema = z
  .object({
    state: z.enum(["checking", "current", "updated", "skipped", "failed"]),
    branch: boundedText(maxPathLength).optional(),
    behind: safeCount().optional(),
    reason: z
      .enum([
        "changes",
        "untracked",
        "local-commits",
        "diverged",
        "other-branch",
        "no-upstream",
        "unknown-default",
        "agent-working",
        "git-busy",
        "operation",
        "unavailable",
        "authentication",
        "remote",
        "git",
      ])
      .optional(),
  })
  .refine(({ state, reason }) => (state !== "skipped" && state !== "failed") || !!reason);

export type GitAutoPullStatus = z.output<typeof gitAutoPullStatusSchema>;

export const agentOverridesSchema = z
  .record(agentIdSchema, z.boolean())
  .refine((values) => Object.keys(values).length <= maxAgents);
export const maxDisplayNameLength = 64;
export const maxMachineIconLength = 32;

/** The most bytes of the path of a project's icon. */
export const maxProjectIconLength = 1024;

/** The pictures a machine can have. A later version may add some. */
export const machineIcons = [
  "server",
  "cloud",
  "desktop",
  "laptop",
  "mini-pc",
  "workstation",
  "linux",
  "board",
  "container",
] as const;
export type MachineIcon = (typeof machineIcons)[number];

export function isMachineIcon(value: unknown): value is MachineIcon {
  return (machineIcons as readonly unknown[]).includes(value);
}

/** The chosen icon, or else the detected one. Undefined when this version knows neither. */
export function machineIconOf(machine: {
  icon?: string;
  detectedIcon?: string;
}): MachineIcon | undefined {
  return [machine.icon, machine.detectedIcon].find(isMachineIcon);
}

/** What is in the way when the server cannot keep its computer awake, or cannot be sure of it. */
export const awakeProblems = ["unavailable", "sign-in-screen"] as const;
export type AwakeProblem = (typeof awakeProblems)[number];
export const maxAwakeProblemLength = 32;

/** The longest project name, in characters. */
export const maxProjectNameLength = 100;

export const archiveAfterMergeSchema = z.enum(["off", "now", "day", "week"]);
export type ArchiveAfterMerge = z.infer<typeof archiveAfterMergeSchema>;

export const subagentSettings = {
  subagentDepth: z.int().min(1).max(8),
  subagentsRunning: z.int().min(1).max(16),
  subagentFailures: z.int().min(1).max(10),
};

const randomId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const scheduleIdSchema = randomId;
export const webhookIdSchema = randomId;
/** An open word, or empty for none. Read one that you do not know as none. */
/** The coordinator of a mission and one session for each of its parts. */
export const maxMissionCutOff = 201;
export const missionColorSchema = z.string().regex(/^[a-z-]{0,32}$/);
export const runOutcomeSchema = z.enum([
  "starting",
  "started",
  "sent",
  "skipped",
  "missed",
  "no-work",
  "failed",
  "interrupted",
]);

const watchWord = z.string().regex(/^[a-z-]{1,16}$/);
export const watchSummarySchema = z.object({
  state: watchWord,
  reason: watchWord.nullable().optional(),
  until: safeCount().nullable().optional(),
  wakes: safeCount().max(5),
});

export const pullRequestSummarySchema = z.object({
  number: safeCount().positive(),
  state: z.enum(["open", "draft", "merged", "closed"]),
  checks: z.enum(["none", "pending", "passed", "failed"]),
  failed: safeCount().max(99_999),
  held: safeCount().optional(),
  pending: safeCount().max(99_999),
  watch: watchSummarySchema.nullable().optional(),
  /**
   * Present while an open pull request merges without anyone: automatic merging is on, or it is in
   * a merge queue. Absent when it does not, or when the server does not know.
   */
  landing: z.literal(true).optional(),
});
export type PullRequestSummary = z.output<typeof pullRequestSummarySchema>;

export const sessionSearchSchema = z.object({
  branch: boundedText(maxPathLength).optional(),
  links: z
    .array(z.object({ number: safeCount().positive(), title: boundedText(300).or(z.literal("")) }))
    .max(100),
});
export type SessionSearch = z.output<typeof sessionSearchSchema>;

export const linksSummarySchema = z.object({
  pulls: safeCount(),
  issues: safeCount(),
  /**
   * The most urgent of the pull requests: `failed`, `attention`, `running`, `open` or `done`, in
   * that order. Null without pull requests.
   */
  state: linkWordSchema.nullable(),
  /**
   * Present when a pull request is ready to merge and none has failed, waits for changes or waits
   * for a review by the person signed in to the forge.
   */
  ready: z.literal(true).optional(),
});
export type LinksSummary = z.output<typeof linksSummarySchema>;

export const agentSettingsAccessSchema = z.enum(["default", "widened"]);
export const agentAnswerScopeSchema = z.enum(["started", "any"]);

export const settingsEntityId = "machine";
/** The `id` of the one entity of the kind `favorites`. */
export const favoritesEntityId = "machine";
export const maxSettingsBytes = 64 * 1024;

/** The longest request kind in a session's `request` field, in characters. */
export const maxRequestKindLength = 64;

export const maxModelIdLength = 100;
export const maxThinkingLevelIdLength = 32;

function printableId(max: number) {
  return z
    .string()
    .regex(
      new RegExp(`^[!#-\\[\\]-~]{1,${max}}$`),
      `expected 1 to ${max} printable ASCII characters other than a space, " and \\`,
    );
}

export const modelIdSchema = printableId(maxModelIdLength);
/** The longest name of a model, or of the provider it runs through, in characters. */
export const maxModelNameLength = 200;

/** A model a person starred, as every client of the server shows it. */
export const favoriteModelSchema = z.object({
  agent: agentIdSchema,
  model: modelIdSchema,
  /** What to show while the agent's own list of models is not loaded. */
  name: boundedText(maxModelNameLength),
  /** The name of the API provider, when the agent reports one. */
  provider: boundedText(maxModelNameLength).optional(),
});
export type FavoriteModel = z.output<typeof favoriteModelSchema>;

/** The most favorites a server keeps. `favorites.add` fails with `limit_reached` past it. */
export const maxFavoriteModels = 50;
/**
 * The most the `data` of the `favorites` entity takes, encoded. Past it, the same failure. It is
 * what the largest directory leaves free in one frame.
 */
export const maxFavoritesBytes = 8 * 1024;

export const copilotAgentIdSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const thinkingLevelIdSchema = printableId(maxThinkingLevelIdLength);

/** The most models one agent's preferences name in each list. */
export const maxPreferredModels = 100;
/** The most models people add by hand to one agent. */
export const maxAddedModels = 20;
/** The most the `agentPreferences` setting takes, encoded, so that settings stay within one frame. */
export const maxAgentPreferencesBytes = 16 * 1024;

export const quickRepliesSchema = z
  .record(agentIdSchema, z.boolean())
  .refine((rows) => Object.keys(rows).length <= 64);

/** Whether usage outside Whaleshark may be read, by agent. One that is not in it was not answered. */
export const usageSourcesSchema = z
  .record(agentIdSchema, z.boolean())
  .refine((rows) => Object.keys(rows).length <= 64);

export const addedModelSchema = z.strictObject({
  id: modelIdSchema,
  /** Absent shows the id. */
  name: boundedText(maxModelNameLength).optional(),
});
export type AddedModel = z.output<typeof addedModelSchema>;

/** How people set up one agent on a connection. Every field is optional; absent is the default. */
export const agentPreferenceSchema = z.strictObject({
  /** A turned-off agent is left out of every picker, and no session or automation starts with it. */
  off: z.boolean().optional(),
  /** Models left out of pickers, except where a session already uses one. */
  hidden: z.array(modelIdSchema).max(maxPreferredModels).optional(),
  /** Models in the order people put them; models it does not name follow in the agent's order. */
  order: z.array(modelIdSchema).max(maxPreferredModels).optional(),
  /** Models people added by id, listed with the agent's own. */
  added: z
    .array(addedModelSchema)
    .max(maxAddedModels)
    .refine(
      (rows) => new Set(rows.map((row) => row.id)).size === rows.length,
      "expected unique ids",
    )
    .optional(),
  /** The model picked when someone switches to the agent. Absent or null for the agent's own. */
  startWith: modelIdSchema.nullable().optional(),
  env: agentVariablesSchema.optional(),
});
export type AgentPreference = z.output<typeof agentPreferenceSchema>;

export const agentPreferencesSchema = z
  .record(agentIdSchema, agentPreferenceSchema)
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= maxAgentPreferencesBytes,
    `expected at most ${maxAgentPreferencesBytes} bytes`,
  );
export type AgentPreferences = z.output<typeof agentPreferencesSchema>;

/** The most models `onlyModels` names for one agent. */
export const maxOnlyModels = 500;
/** The most the `onlyModels` setting takes, encoded. */
export const maxOnlyModelsBytes = 32 * 1024;

/**
 * For an agent in it, pickers list only the models it names, without those its `hidden` names, so
 * that a model the agent adds later is left out. An agent not in it has all but its `hidden` ones.
 * It stands beside `agentPreferences` because a client that does not know a field in there cannot
 * read the settings, and would drop the field when it saves.
 */
export const onlyModelsSchema = z
  .record(agentIdSchema, z.array(modelIdSchema).max(maxOnlyModels))
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= maxOnlyModelsBytes,
    `expected at most ${maxOnlyModelsBytes} bytes`,
  );
export type OnlyModels = z.output<typeof onlyModelsSchema>;

export const branchNamingSchema = z.enum(["prefix", "semantic", "custom"]);
export type BranchNamingChoice = z.output<typeof branchNamingSchema>;

/** The agent and model that new sessions start with, as a client keeps them for the machine. */
export const newSessionAgentSchema = z.object({
  agent: agentIdSchema,
  /** Null for the agent's default model. */
  model: modelIdSchema.nullable(),
  /** Null for the model's default level. */
  thinkingLevel: thinkingLevelIdSchema.nullable(),
  fast: z.boolean(),
});
export const agentWriterSchema = newSessionAgentSchema.omit({ fast: true });
export const apiWriterSchema = z.strictObject({ api: z.literal(true), model: titleModelSchema });
export const shortTextWriterSchema = agentWriterSchema.or(apiWriterSchema);
export type ShortTextWriter = z.output<typeof shortTextWriterSchema>;
export const titleWriterSchema = agentWriterSchema.or(z.literal("api"));
export type TitleWriter = z.output<typeof titleWriterSchema>;

export type NewSessionAgent = z.output<typeof newSessionAgentSchema>;

const price = z
  .number()
  .min(0)
  .max(10_000)
  .refine((n) => Number(n.toFixed(6)) === n);
export const priceRowSchema = z.strictObject({
  agent: agentIdSchema.nullable(),
  model: modelIdSchema,
  input: price,
  output: price,
  cacheRead: price,
  cacheWrite: price,
});
export type PriceRow = z.output<typeof priceRowSchema>;

export function priceRowsSchema(limit: number) {
  return z.custom<PriceRow[]>((rows) => {
    if (!Array.isArray(rows) || rows.length > limit) return false;
    const seen = new Set<string>();
    for (const row of rows) {
      const parsed = priceRowSchema.safeParse(row);
      if (!parsed.success) return false;
      const key = `${parsed.data.agent ?? ""}:${parsed.data.model.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
    }
    return true;
  }, `Expected up to ${limit} distinct model prices from 0 to 10,000 with at most six decimal places.`);
}

/** The most prices of their own that people set on a server. */
export const maxPriceOverrides = 200;
export const priceOverridesSchema = priceRowsSchema(maxPriceOverrides);

export const modelAliasSchema = z.strictObject({
  agent: agentIdSchema.nullable(),
  model: modelIdSchema,
  countAs: modelIdSchema,
});
export type ModelAlias = z.output<typeof modelAliasSchema>;

export function resolveModels(rows: readonly ModelAlias[]) {
  const targets = new Map<string, string>();
  const names = new Map<string, string>();
  for (const { agent, model, countAs } of rows) {
    const key = (agent ?? "") + ":" + model.toLowerCase();
    if (targets.has(key)) throw new Error("Duplicate model mapping");
    targets.set(key, countAs);
    names.set((agent ?? "") + ":" + countAs.toLowerCase(), countAs);
  }
  const resolved = new Map<string, string>();
  function resolve(agent: string, model: string) {
    const start = agent + ":" + model.toLowerCase();
    const known = resolved.get(start);
    if (known !== undefined) return known;
    let id = model.toLowerCase();
    for (let step = 0; step <= rows.length; step++) {
      const key = agent + ":" + id;
      const target = targets.get(key) ?? targets.get(":" + id);
      if (!target) {
        const name = names.get(key) ?? names.get(":" + id);
        if (name) resolved.set(start, name);
        return name ?? model;
      }
      id = target.toLowerCase();
    }
    throw new Error("Model mappings must not form a loop");
  }
  for (const { agent, model } of rows) resolve(agent ?? "", model);
  return (agent: string, model: string | null) =>
    model === null || !rows.length ? model : resolve(agent, model);
}

export const modelAliasesSchema = z
  .array(modelAliasSchema)
  .max(200)
  .refine((rows) => {
    if (rows.length > 200) return false;
    try {
      resolveModels(rows);
      return true;
    } catch (error) {
      if (error instanceof Error) return false;
      throw error;
    }
  }, "Use distinct model mappings without loops.");

/**
 * `needs-you`: at least one request is open. A turn runs and waits on it, or no turn runs and
 * something in the background or the server itself asks.
 */
export const sessionStates = ["idle", "working", "needs-you", "done", "stopped", "error"] as const;
export type SessionState = (typeof sessionStates)[number];

/**
 * A session's state as a client reads it. A state this version does not know is read as `idle`,
 * so that an older client meets a newer server's states without failing.
 */
export const sessionStateSchema = z
  .string()
  .transform((state): SessionState =>
    (sessionStates as readonly string[]).includes(state) ? (state as SessionState) : "idle",
  );

/**
 * A session's oldest open request, while it is `needs-you`. Its details are on the timeline, in the
 * item whose `seq` this names. `kind` is an open set: `approval` or `question` in this version.
 */
export const sessionRequestSchema = z.object({
  id: requestIdSchema,
  kind: boundedText(maxRequestKindLength),
  /** When it arrived, in milliseconds since the epoch. */
  at: safeCount(),
  /** The `seq` of its `request` item. */
  seq: safeCount(),
});

export type SessionRequest = z.output<typeof sessionRequestSchema>;

export const maxSessionQueue = 20;

/** The entries are read with `sessions.queue`. */
export const sessionQueueSchema = z.object({
  count: z.int().min(0).max(maxSessionQueue),
  /** Starts at 0, and grows by one at every change. */
  version: safeCount(),
});

export type SessionQueue = z.output<typeof sessionQueueSchema>;

/** How full the agent's context window is, in tokens. `used` may pass `limit`. */
export const sessionContextSchema = z.object({
  used: safeCount(),
  limit: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
});

export type SessionContext = z.output<typeof sessionContextSchema>;

/** The most steps a session's plan holds. */
export const maxPlanSteps = 30;
/** The longest text of a plan step, in characters. */
export const maxPlanStepLength = 200;
/** The longest state of a plan step, in characters. */
export const maxPlanStateLength = 32;

/**
 * One step of the agent's plan. `state` is `todo`, `doing` or `done`, and a later server may send
 * other lowercase words: read one you do not know as `todo`.
 */
export const planStepReadSchema = z.object({
  text: boundedText(maxPlanStepLength),
  state: boundedText(maxPlanStateLength),
});

export const planStepSchema = z.object({
  text: boundedText(maxPlanStepLength),
  state: z.enum(["todo", "doing", "done"]),
});

export type PlanStep = z.output<typeof planStepSchema>;

/** The longest `suggestion` of a session, in characters. */
export const maxPromptSuggestionLength = 2000;

export const promptSuggestionSchema = boundedText(maxPromptSuggestionLength);

/** The longest `reason` of a session's `hold`, in characters. */
export const maxHoldReasonLength = 80;

/**
 * A session held working by a tool: what runs, and when the hold ends in milliseconds since the
 * epoch.
 */
export const sessionHoldSchema = z.object({
  reason: boundedText(maxHoldReasonLength),
  until: safeCount(),
});

export type SessionHold = z.output<typeof sessionHoldSchema>;

const maxBackgroundKindLength = 32;
/** The most entries of a session's `background`, those that ended among them. */
export const maxBackgroundEntries = 32;
/** The longest `text` of an entry of a session's `background`, in characters. */
export const maxBackgroundTextLength = 200;

/**
 * Something the agent runs beside the conversation, also while no turn runs. `kind` is `command`,
 * `subagent` or `other`, and a later server may send another: read it as `other`.
 */
export const sessionBackgroundSchema = z.object({
  /** Names it to `sessions.stopBackground`. */
  id: entityIdSchema,
  kind: boundedText(maxBackgroundKindLength),
  /** The command, or what the agent calls it. */
  text: boundedText(maxBackgroundTextLength),
  /** When it started, in milliseconds since the epoch. */
  since: safeCount(),
  /** The subagent's item in the session's timeline, where it has one. */
  item: itemIdSchema.optional(),
  /** Whether `sessions.stopBackground` can stop it alone. */
  canStop: z.boolean(),
  /**
   * Absent while it runs. `how` is `done`, `failed` or `stopped`, and a later server may send
   * another. The server keeps only the few that ended last, and none once the agent is closed.
   */
  end: z.object({ at: safeCount(), how: boundedText(maxBackgroundKindLength) }).optional(),
});

export type SessionBackground = z.output<typeof sessionBackgroundSchema>;

/** What the agent of a session runs in the background and did not end. */
export function runningBackground(session: {
  background?: readonly SessionBackground[] | undefined;
}): SessionBackground[] {
  return session.background?.filter(({ end }) => !end) ?? [];
}

export function sessionWorking(session: {
  state: string;
  background?: readonly SessionBackground[] | undefined;
}): boolean {
  return session.state === "working" || runningBackground(session).length > 0;
}

/** Whether a restart of the server cuts something of the session off: a turn or background work. */
export function losesWorkOnRestart(session: {
  state: string;
  background?: readonly SessionBackground[] | undefined;
}): boolean {
  return session.state === "needs-you" || sessionWorking(session);
}

/** The most agents a session's `earlierAgents` names. */
export const maxEarlierAgents = 3;

/** The longest text of a session's `line`, in characters. */
export const maxSessionLineLength = 160;

/**
 * What is going on in a session: `request` is what it asks of the person, `step` what the agent
 * does now, and `answer` how the agent's last answer starts, or why the last turn failed. The text
 * is one line of plain text. `files` is there when a `request` line speaks for several requests that
 * each only read, or only edit, files: how many files they are about together.
 */
export const sessionLineSchema = z.object({
  kind: z.enum(["request", "step", "answer"]),
  text: boundedText(maxSessionLineLength),
  files: safeCount().min(2).optional(),
});

export type SessionLine = z.output<typeof sessionLineSchema>;

/** A session's line as a client reads it: null when this version does not know its kind. */
export const sessionLineReadSchema = z.unknown().transform((line): SessionLine | null => {
  const known = sessionLineSchema.safeParse(line);
  return known.success ? known.data : null;
});

/** The longest branch a session's worktree names, in UTF-8 bytes. */
export const maxWorktreeBranchBytes = 255;

/** The branch a worktree was made on: 1 to 255 bytes of UTF-8, with no control character. */
export const worktreeBranchSchema = z.string().refine((branch) => {
  const bytes = new TextEncoder().encode(branch).length;
  return bytes >= 1 && bytes <= maxWorktreeBranchBytes && !/\p{Cc}/u.test(branch);
}, `expected 1 to ${maxWorktreeBranchBytes} bytes with no control character`);

/**
 * The states of a session's worktree this version knows: `missing` when its folder is gone or is no
 * longer a linked worktree of its repository, and `removed` once the server removed it.
 */
export const worktreeStates = ["ready", "missing", "removed"] as const;
export type WorktreeState = (typeof worktreeStates)[number];

/** A worktree's state as a client reads it. A state this version does not know is read as `missing`. */
export const worktreeStateSchema = z
  .string()
  .transform((state): WorktreeState =>
    (worktreeStates as readonly string[]).includes(state) ? (state as WorktreeState) : "missing",
  );

export const sessionWorktreeSchema = z.object({
  /** Not changed when another branch is checked out in the worktree. */
  branch: worktreeBranchSchema,
  state: worktreeStateSchema,
  cleaned: z.literal(true).optional(),
});

/** One of `missionNoticeLevels`: an open word. An app that does not know it shows none as chosen. */
export const missionNoticesSchema = z.string().regex(/^[a-z-]{1,32}$/);

/** The states of a thread that this version knows, as `mission-thread` sends them. */
export const missionThreadStates = [
  "archived",
  "resolved",
  "queued",
  "suggested",
  "waiting",
  "working",
  "landing",
  "review",
  "idle",
] as const;
export type MissionThreadState = (typeof missionThreadStates)[number];

/** The longest `about` of a thread, in UTF-16 units. */
export const maxThreadAboutLength = 500;

/** What a thread has that a person can start, and one that waits for room. */
const threadSuggestionSchema = z.object({
  /** The newest item in the chat with the act `suggested` that names it. Null when there is none. */
  card: itemIdSchema.nullable(),
  /** Its session is being made now, while it is still `queued`. */
  starting: z.literal(true).optional(),
  /** Its last start failed. `about` says why. */
  failed: z.literal(true).optional(),
});

/** The other computer of the person that a thread runs on, or ran on last. */
export const threadPlaceSchema = z.object({
  computer: serverIdSchema,
  name: boundedText(maxMachineNameLength),
  /** The session there. Null while it is not known whether it began. */
  session: boundedText(maxAwaySessionLength).nullable(),
});

/** A thread of a mission: a part of its plan together with the session that works on it. */
export const missionThreadSchema = z.object({
  mission: missionIdSchema,
  title: boundedText(200),
  /** One of `missionThreadStates`: an open word. Read one you do not know as `idle`. */
  state: linkWordSchema,
  /** Since when it is in this state, in milliseconds since the epoch. */
  since: safeCount(),
  /** Null before it has started, when its conversation was deleted, or with `on`. */
  session: entityIdSchema.nullable(),
  /** Present while it runs, or ran last, on another computer of the person. `session` is null then. */
  on: threadPlaceSchema
    .extend({
      /** Present while that computer cannot be reached. */
      unreachable: z.literal(true).optional(),
    })
    .optional(),
  /** Present only when removing this thread's folder deleted its conversation. */
  deletedWithFolder: z.literal(true).optional().catch(undefined),
  /** What a suggestion is about or why it could not start. The last note for a deleted conversation. */
  about: z.string().max(maxThreadAboutLength),
  /**
   * Present while it has no session and was suggested, waits for room or could not start. Absent
   * when it was turned down, and from a server without `mission-suggestions`.
   */
  suggestion: threadSuggestionSchema.optional(),
  /** Who made it: `coordinator`, `person`, `moved` or `schedule`. An open word. */
  origin: linkWordSchema,
  /** Set while its part is done, whatever its state is. */
  resolvedAt: safeCount().nullable(),
  /** An open word naming who resolved it. Null when no resolution or no resolver is known. */
  resolvedBy: linkWordSchema.nullable(),
  createdAt: safeCount(),
});
export type MissionThread = z.output<typeof missionThreadSchema>;

/** Kinds are lowercase ASCII words. */
export const entityKinds = {
  /** The machine the server runs on. There is exactly one, and it is never removed. */
  machine: {
    data: z.object({
      /** The display name when one is set, and otherwise the host name. */
      name: boundedText(maxMachineNameLength),
      /** Absent from older servers, which have no `displayName` setting either. */
      hostName: boundedText(maxMachineNameLength).optional(),
      /**
       * The chosen icon, and empty while none is. An open string. Absent from older servers, which
       * have no `displayIcon` setting either.
       */
      icon: z.string().max(maxMachineIconLength).optional(),
      /** What the server found its machine to be. Absent when it cannot tell. An open string. */
      detectedIcon: boundedText(maxMachineIconLength).optional(),
      /** The number of archived sessions. Absent from older servers: unknown. */
      archivedSessions: safeCount().optional(),
      deletedSession: entityIdSchema.optional(),
      /**
       * What was in the way when the server last tried to keep its computer awake. An open string.
       * Absent while nothing was, and from older servers.
       */
      awakeProblem: boundedText(maxAwakeProblemLength).optional(),
      /** The server's id for life, unlike the entity's. Absent from older servers. */
      serverId: serverIdSchema.optional(),
    }),
  },
  /**
   * A removed project's `data` is `{ removed: true }`: a client drops it and its sessions. An older
   * client cannot read that `data`, and keeps its copy until its next reset.
   */
  project: {
    data: z.union([
      z.object({ removed: z.literal(true) }),
      z.object({
        /** The project's name, for people. Two projects may have the same name. */
        name: boundedText(maxProjectNameLength),
        withoutFolder: z.literal(true).optional(),
        /** Excluded from interactive new sessions. Existing sessions and schedules stay. */
        archived: z.literal(true).optional(),
        /** The folder's real path. No two projects have the same path. */
        path: boundedText(maxPathLength),
        /** The result of a folder check. Absence says nothing about whether the path exists. */
        folderMissing: z.boolean().optional(),
        /** Absent from older servers. */
        trust: projectTrustReadSchema.optional(),
        /**
         * The environment variables the project's sessions start with, over their agent's. Absent
         * when there are none, and from older servers.
         */
        env: agentVariablesSchema.optional(),
        /**
         * What projects on several computers have in common when they are the same one: the host
         * and path of their address, or the name of their folder. Absent for one that is with no
         * other, while it is not known yet, and from older servers.
         */
        sharedKey: boundedText(2100).optional(),
        /** The address of its Git repository, without secrets. Absent when it has none. */
        address: boundedText(2048).optional(),
        /** True when the person keeps apart those with this `sharedKey`. */
        apart: z.literal(true).optional(),
        /**
         * The agent and model chosen for its new sessions, on all of the person's computers. Absent
         * while they follow the settings of the machine, and from older servers.
         */
        commands: savedCommandsSchema.optional(),
        repositoryDefaults: repositoryDefaultsSchema.optional(),
        startAgent: newSessionAgentSchema.optional(),
        agentOverrides: agentOverridesSchema.optional(),
        /** The permission mode chosen for its new sessions on this machine: an open string. */
        startMode: boundedText(maxModeIdLength).optional(),
        /**
         * The icon chosen, by its path in the project, and empty for the project's letter. Absent
         * while it has the one `projects.icon` finds, and from older servers.
         */
        icon: z.string().max(maxProjectIconLength).optional(),
        folderMark: folderMarkSchema.optional().catch(undefined),
        agentBrowserAccess: z.boolean().optional(),
        /**
         * How its commits and pull requests are written, on all of the person's computers. Absent
         * while nobody chose it, and from older servers.
         */
        gitText: projectGitTextSchema.optional(),
        gitAutoPull: z.boolean().optional(),
        gitAutoPullStatus: gitAutoPullStatusSchema.optional(),
        titleInstructions: titleInstructionsSchema.optional(),
      }),
    ]),
  },
  /**
   * A session is removed only with its project, and has no tombstone of its own: a client drops
   * the sessions of a removed project.
   */
  session: {
    data: z
      .object({
        project: entityIdSchema,
        comparison: z
          .object({ id: z.uuid(), agent: agentIdSchema, model: modelIdSchema })
          .optional(),
        move: sessionMoveSchema.optional(),
        moveProposal: moveProposalSchema.optional(),
        startedBy: entityIdSchema.nullable().optional(),
        /** The automation whose run started it. It stays after the automation was deleted. */
        schedule: scheduleIdSchema.optional(),
        webhook: webhookIdSchema.optional(),
        /** The person put it among their sessions, though a run started it. Absent from older servers. */
        kept: z.literal(true).optional(),
        /**
         * The mission it belongs to, and the part it works on. The coordinator has no part. A client
         * shows it inside the mission only.
         */
        mission: z.object({ id: missionIdSchema, part: missionIdSchema.optional() }).optional(),
        parent: entityIdSchema.nullable().optional(),
        agent: agentIdSchema,
        /** Its title, for people. Empty in this version. */
        title: z.string(),
        /** Where its last turn stands. */
        state: sessionStateSchema,
        /** When it started, in milliseconds since the epoch. */
        created: safeCount(),
        /** When the user last sent it a message, a turn last ended, or it started. */
        lastActivity: safeCount(),
        /**
         * When its turn started, in milliseconds since the epoch, moved on by the time the turn
         * waited for answers. Absent while none works, and from older servers.
         */
        workingSince: safeCount().optional(),
        /** Its oldest open request while it is `needs-you`, otherwise null. Absent from older servers. */
        request: sessionRequestSchema.nullable().optional(),
        /** Its permission mode: an open string. Absent from older servers. */
        mode: boundedText(maxModeIdLength).optional(),
        /** The chosen model, or null for the agent's default. Absent from older servers. */
        model: modelIdSchema.nullable().optional(),
        /** The chosen level, or null for the model's default. Absent from older servers. */
        thinkingLevel: thinkingLevelIdSchema.nullable().optional(),
        fast: z.boolean().optional(),
        piStatus: z.array(boundedText(160)).max(8).optional(),
        copilotAgent: copilotAgentIdSchema.nullable().optional(),
        contextTier: thinkingLevelIdSchema.nullable().optional(),
        ultracode: z.boolean().optional(),
        /** As the agent last reported it, or null before its first report. Absent from older servers. */
        context: sessionContextSchema.nullable().optional(),
        /**
         * The agent's latest plan, its steps in order. Absent while the agent has reported none, and
         * from older servers.
         */
        plan: z.array(planStepReadSchema).max(maxPlanSteps).optional(),
        /**
         * The prompt the agent predicts the user sends next, offered while the session waits for
         * one. Absent while there is none, and from older servers.
         */
        suggestion: promptSuggestionSchema.optional(),
        /** Null while there is nothing to say. Absent from older servers: read as null. */
        line: sessionLineReadSchema.optional(),
        /**
         * The agents that ran it before its present one, the latest first, each once and without the
         * present one. Absent while there are none, and from older servers.
         */
        earlierAgents: z
          .array(z.object({ id: agentIdSchema, name: agentText }))
          .max(maxEarlierAgents)
          .optional(),
        /** Absent from older servers. */
        queue: sessionQueueSchema.optional(),
        /**
         * While a tool holds the session working: what runs and when the hold ends, in milliseconds
         * since the epoch. Otherwise null. Absent from older servers.
         */
        hold: sessionHoldSchema.nullable().optional(),
        /**
         * What the agent put in the background, the oldest first. It does not make the session
         * `working`. Absent while there is nothing, and from older servers.
         */
        background: z.array(sessionBackgroundSchema).max(maxBackgroundEntries).optional(),
        /** A subagent is starting, running inside the agent or working on another computer. */
        hasRunningSubagents: z.boolean().optional(),
        /** A command may still be running before the agent lists it as background work. */
        unconfirmedCommands: z.boolean().optional(),
        /** Whether there is something the user has not seen. Absent from older servers: read as false. */
        unread: z.boolean().optional(),
        unreadRevision: z.int().optional(),
        /** When it was pinned, in milliseconds since the epoch. Absent from older servers: read as null. */
        pinnedAt: safeCount().nullable().optional(),
        neverAutoArchive: z.boolean().optional(),
        limitWait: z
          .object({
            resetsAt: safeCount().nullable(),
            action: z.enum(["continue", "snooze", "none"]),
          })
          .nullable()
          .optional(),
        /** Wake time in epoch milliseconds, or `untilWoken` for no timer. Read absence as null. */
        snoozedUntil: safeCount().nullable().optional(),
        /** When its snooze last ended by the clock, in milliseconds since the epoch. Absent otherwise, and from older servers. */
        wokeAt: safeCount().optional(),
        /** When it was archived, in milliseconds since the epoch. Absent from older servers: read as null. */
        archivedAt: safeCount().nullable().optional(),
        /**
         * The session's own worktree, or null when it uses its project's folder or inherits its
         * parent's folder. Read an absent field from an older server as null.
         */
        worktree: sessionWorktreeSchema.nullable().optional(),
        pullRequest: pullRequestSummarySchema.nullable().optional(),
        /**
         * It went back to an earlier message, which `sessions.undoGoBack` can still undo. `files` says
         * whether the files went back too.
         */
        wentBack: z.object({ files: z.boolean() }).optional(),
        /** Absent while nothing is linked, and from older servers. */
        links: linksSummarySchema.optional(),
        search: sessionSearchSchema.optional(),
        /**
         * How many links of guests to it work, and how many pages show it to them now. Absent while
         * there is no link, and from older servers.
         */
        shared: z.object({ links: safeCount(), watching: safeCount() }).optional(),
      })
      .transform((data) =>
        data.pullRequest?.watch === undefined
          ? data
          : { parent: null, limitWait: null, archivedAt: null, ...data },
      ),
  },
  /** The machine's default settings. There is exactly one, with the id `machine`. */
  settings: {
    data: z.object({
      /** The mode a new session starts in when its agent offers it. */
      defaultPermissionMode: boundedText(maxModeIdLength),
      defaultProjectTrust: projectTrustReadSchema,
      /** Null while none is set. Absent from older servers. */
      newSessionAgent: newSessionAgentSchema.nullable().optional(),
      /** Null while none is set. Absent from older servers. */
      titleWriter: titleWriterSchema.nullable().optional(),
      gitTextWriter: shortTextWriterSchema.nullable().optional(),
      dictationWriter: shortTextWriterSchema.nullable().optional(),
      titleInstructions: titleInstructionsSchema.optional(),
      titleApi: titleApiSchema.nullable().optional(),
      titleKeySet: z.boolean().optional(),
      /** The folder new worktrees go into, or null for the default. Absent from older servers. */
      worktreeFolder: boundedText(maxPathLength).nullable().optional(),
      /** The folder for new projects. Null for `newProjectsFolder`. Absent from older servers. */
      projectsFolder: boundedText(maxPathLength).nullable().optional(),
      /** The prefix of the branch names the server forms. Absent from older servers. */
      branchPrefix: z.string().max(maxPathLength).optional(),
      /** How the server forms branch names. Absent from older servers. */
      branchNaming: branchNamingSchema.optional(),
      /** What a name follows while `branchNaming` is `custom`. Absent from older servers. */
      branchInstructions: z.string().max(maxPathLength).optional(),
      /** How commits and pull requests are written. Absent from older servers, as the next three. */
      gitTextStyle: gitTextStyleSchema.optional(),
      /** What they follow while `gitTextStyle` is `custom`. */
      gitTextRules: gitTextRulesSchema.optional(),
      /** Whether a written description follows the template of its repository. */
      pullRequestTemplate: z.boolean().optional(),
      /** Whether merge and squash messages lose the lines that credit an agent. */
      dropAgentCredit: z.boolean().optional(),
      gitAutoPull: z.boolean().optional(),
      /** Absent or empty while the machine goes by its host name. */
      displayName: z.string().max(maxMachineNameLength).optional(),
      /** Absent or empty while the machine has its detected icon. */
      displayIcon: z.string().max(maxMachineIconLength).optional(),
      priceOverrides: priceOverridesSchema.optional(),
      modelAliases: modelAliasesSchema.optional(),
      subagentDepth: subagentSettings.subagentDepth.optional(),
      subagentsRunning: subagentSettings.subagentsRunning.optional(),
      subagentFailures: subagentSettings.subagentFailures.optional(),
      continueAfterLimit: z.boolean().optional(),
      archiveAfterMerge: archiveAfterMergeSchema.optional(),
      archiveInactive: z.boolean().optional(),
      archiveIdleDays: z.int().min(1).max(365).optional(),
      archiveKeepPullRequests: z.boolean().optional(),
      archiveOnClose: z.boolean().optional(),
      snoozeUntilLimit: z.boolean().optional(),
      prepareWorktrees: z.boolean().optional(),
      worktreeSweep: z.boolean().optional(),
      worktreeIdleDays: z.int().min(1).max(365).optional(),
      windowsShell: windowsShellSchema.optional(),
      windowsShells: windowsShellsSchema.optional(),
      agentBrowserAccess: z.boolean().optional(),
      allowPortForwardStreams: z.boolean().optional(),
      discoverSessionPorts: z.boolean().optional(),
      agentSettingsAccess: agentSettingsAccessSchema.optional(),
      agentAnswerScope: agentAnswerScopeSchema.optional(),
      quickReplies: quickRepliesSchema.optional(),
      /** Absent from older servers, which read the usage of every agent. */
      usageSources: usageSourcesSchema.optional(),
      /** Whether agents that can are asked for a predicted next prompt. Absent from older servers. */
      promptSuggestions: z.boolean().optional(),
      /** Whether the server keeps its computer awake while an agent works. Absent from older servers. */
      keepAwake: z.boolean().optional(),
      keepRecord: z.boolean().optional(),
      /** Whether apps may update the server without being asked. Absent from older servers. */
      updateByItself: z.boolean().optional(),
      updateAgents: z.boolean().optional(),
      checkAgentUpdates: z.boolean().optional(),
      /** Absent from older servers. */
      agentPreferences: agentPreferencesSchema.optional(),
      /** Absent from older servers. */
      onlyModels: onlyModelsSchema.optional(),
      /** Absent from older servers. */
      agentDetails: agentDetailsSchema.optional(),
      /**
       * The settings that follow the person and have a value for this computer only. Absent from
       * older servers, whose settings do not follow.
       */
      onlyHere: z.array(z.string()).optional(),
    }),
  },
  mcp: { data: mcpDirectorySchema },
  /** One entity with id `machine`. Refresh status, list and open history when its revision changes. */
  webhooks: { data: z.object({ revision: safeCount() }) },
  schedule: {
    data: z.union([
      z.object({ removed: z.literal(true) }),
      z.object({
        enabled: z.boolean(),
        nextDueAt: safeCount().nullable(),
        updatedAt: safeCount(),
        lastRun: z.object({ outcome: runOutcomeSchema, at: safeCount() }).nullable(),
      }),
    ]),
  },
  /** A mission in short. `missions.get` reads it whole, and a new `updatedAt` says that it changed. */
  mission: {
    data: z.object({
      title: boundedText(100),
      icon: z.string().max(64),
      /** Absent for none. */
      color: missionColorSchema.optional(),
      /** `working` or `reached`: an open word. */
      state: z.string().regex(/^[a-z-]{1,32}$/),
      /** The session of the coordinator. */
      session: entityIdSchema.nullable(),
      done: safeCount(),
      total: safeCount(),
      /**
       * Counts session requests, coordinator asks except those about deleted conversations, and
       * failed threads that none of these is about.
       */
      needsYou: safeCount(),
      /** `missions.get` has open asks, even when none count towards `needsYou`. Absent on older servers. */
      hasAsks: z.literal(true).optional(),
      /** How many decisions that the person may see differently were not seen yet. */
      newDecisions: safeCount(),
      /** Absent from a server without `mission-notices`. */
      notify: missionNoticesSchema.optional(),
      createdAt: safeCount(),
      updatedAt: safeCount(),
      archivedAt: safeCount().nullable(),
      /**
       * How many files the library shows, and when it last changed: 0 before the first change, and
       * always more after the next. A new value says that `missions.library` returns something else.
       * It leaves `updatedAt` as it is. Absent from a server without `mission-library`.
       */
      library: z.object({ files: safeCount(), changedAt: safeCount() }).optional(),
      /** Since when it is paused. Absent from an older server, as the two below. */
      pausedAt: safeCount().nullable().optional(),
      /**
       * The sessions whose work a pause ended and that did nothing since: the coordinator first,
       * then in the order of the plan. A change of it leaves `updatedAt` as it is.
       */
      cutOff: z.array(entityIdSchema).max(maxMissionCutOff).optional(),
      /**
       * How much news waits that the coordinator will not be told by itself. A change of it leaves
       * `updatedAt` as it is.
       */
      newsWaiting: safeCount().optional(),
      /**
       * When the coordinator last gave a sign, while it works and the server takes it for silent.
       * Null in every other case, and absent from a server without `mission-restart`. A change of it
       * leaves `updatedAt` as it is.
       */
      silentSince: safeCount().nullable().optional(),
    }),
  },
  /**
   * A thread of a mission that is not archived. Its id is that of its part. The state of its session
   * is not repeated here: join the two by `session`. A change of it leaves `updatedAt` of the mission
   * as it is.
   */
  "mission-thread": {
    data: z.union([z.object({ removed: z.literal(true) }), missionThreadSchema]),
  },
  /**
   * The models people starred, in the order they were starred in. There is exactly one, with the
   * id `machine`. Absent from a server without the `favorites` feature.
   */
  favorites: { data: z.object({ models: z.array(favoriteModelSchema) }) },
} as const satisfies Record<string, { data: z.ZodType<Record<string, unknown>> }>;

export type EntityKind = keyof typeof entityKinds;

export type Entity = {
  [K in EntityKind]: {
    kind: K;
    /** Opaque to clients. The pair of `kind` and `id` names an entity. */
    id: string;
    /** The `seq` of the entity's last change. */
    seq: number;
    /** The entity's whole latest state. */
    data: z.output<(typeof entityKinds)[K]["data"]>;
  };
}[EntityKind];

export type MachineEntity = Extract<Entity, { kind: "machine" }>;
export type ProjectEntity = Extract<Entity, { kind: "project" }>;
export type SessionEntity = Extract<Entity, { kind: "session" }>;
export type SettingsEntity = Extract<Entity, { kind: "settings" }>;

/** The schema of a kind's `data`, or undefined for a kind this version does not know. */
export function entityDataSchema(kind: string): z.ZodType<Record<string, unknown>> | undefined {
  const table: Readonly<Record<string, { data: z.ZodType<Record<string, unknown>> }>> = entityKinds;
  return Object.hasOwn(table, kind) ? table[kind]?.data : undefined;
}

/** A received kind is only checked to be a string. */
const entityEnvelopeSchema = z.object({
  kind: z.string(),
  id: entityIdSchema,
  seq: safeCount(),
  data: jsonObject,
});

/**
 * A list of entities. An entity of a kind this version does not know is left out, so that an
 * older client meets a newer server's kinds without failing. The `data` of a known kind is read
 * by that kind's schema, which drops the fields it does not know. An entity whose `data` that
 * schema cannot read, such as a value a newer server added, is left out as well: in a change the
 * client keeps the copy it holds, and on a reset it holds none.
 */
export const entityListSchema = z.array(entityEnvelopeSchema).transform((list) => {
  const known: Entity[] = [];
  for (const entity of list) {
    const data = entityDataSchema(entity.kind)?.safeParse(entity.data);
    if (!data?.success) continue;
    known.push({ kind: entity.kind, id: entity.id, seq: entity.seq, data: data.data } as Entity);
  }
  return known;
});

/**
 * How many entities of a kind this version knows `entityListSchema` left out of `kept` because
 * their `data` could not be read. `received` is the list as it arrived, already accepted by
 * `entityListSchema`; anything else counts as none.
 */
export function unreadableEntities(received: unknown, kept: readonly Entity[]): number {
  if (!Array.isArray(received) || received.length === kept.length) return 0;
  const known = received.filter(
    (entity: { kind?: unknown }) =>
      typeof entity?.kind === "string" && entityDataSchema(entity.kind) !== undefined,
  );
  return known.length - kept.length;
}

/** A directory epoch: made fresh each time the server starts. */
export const epochSchema = boundedText(maxEpochLength);

/** "I hold the directory as it was at this `seq` of this epoch." */
export const cursorSchema = z.object({ epoch: epochSchema, seq: safeCount() });

export type Cursor = z.output<typeof cursorSchema>;

export const directorySubscribeParamsSchema = z.object({
  /** The cursor the client holds. Without one, the reply is a reset. */
  cursor: cursorSchema.optional(),
});

export const directorySubscribeResultSchema = z.object({
  /** The directory's current epoch. */
  epoch: epochSchema,
  /** The directory's current `seq`. */
  seq: safeCount(),
  /** True when `entities` is the whole directory, to replace what the client holds. */
  reset: z.boolean(),
  /** Every entity on a reset; otherwise every entity changed since the cursor, at its latest. */
  entities: entityListSchema,
});

export type DirectorySubscribeResult = z.output<typeof directorySubscribeResultSchema>;

export const directoryChangedSchema = z
  .object({
    /** The directory's epoch. */
    epoch: epochSchema,
    /** The `seq` the receiver must hold for this change to follow on. */
    previous: safeCount(),
    /** The `seq` after the change. */
    seq: safeCount(),
    /** The entities that changed, in their latest state. */
    entities: entityListSchema,
  })
  .refine((change) => change.seq > change.previous, {
    message: "expected seq to be above previous",
    path: ["seq"],
  });

export type DirectoryChanged = z.output<typeof directoryChangedSchema>;
