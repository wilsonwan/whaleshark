import type {
  PlanStep,
  ParsedParams,
  Result,
  AgentCapabilities,
  Limits,
  AgentState,
  Answer,
  AttachmentKind,
  AudioMediaType,
  ImageMediaType,
  OfferedMode,
  PermissionMode,
} from "@whaleshark/protocol";
import type { CliConversation } from "./cli-conversations.ts";
import type { Programs } from "./program.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { AgentSkills } from "./skills/folders.ts";
import type { OwnMcpServers } from "./mcp/configuration.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";
import type { TextCleaner } from "./clean-text.ts";
import type { OfferFolder } from "./folder-approvals.ts";
import type { AnswerLimits } from "./requests.ts";
import type { RequestContext } from "./request-words.ts";

/** What lets `winget install` end without asking anything. */
export const wingetAlone =
  "--source winget --accept-source-agreements --accept-package-agreements --disable-interactivity";

export interface AgentInstall {
  /** One line that is shown to people and run by Bash, or null when there is only documentation. */
  command: string | null;
  docs: string;
  /** The installed agent's own arguments that update it the way it was installed. */
  update?: readonly string[];
  /** Variables for `command` alone. */
  env?: Readonly<Record<string, string>>;
  /** A Bash script that gets what the agent needs. `command` or the update runs in its shell. */
  before?: string;
  /** What `before` does, for people. Goes with `before`. */
  preparation?: string;
  /**
   * On a server that runs on Windows: the one line that is shown to people and run by Windows
   * PowerShell in place of `command`, and its variables. Without it there is only documentation.
   */
  windows?: {
    command: string;
    env?: Readonly<Record<string, string>>;
    /** A line of PowerShell that runs before the command and is not shown. */
    before?: string;
  };
}

/** What an adapter says itself. Whether its agent has side chats follows from the adapter. */
export type AdapterCapabilities = Omit<AgentCapabilities, "sideChat">;

export interface CliOptions extends CheckOptions {
  onReadError?: () => void;
  beforeLoad?: (row: CliConversation) => void;
  checkedModels?: readonly ReportedModel[];
  project?: { folder: string; trusted: boolean; ask: boolean };
}

export interface AgentAdapter {
  readonly dynamicModels?: boolean;
  readonly sessionModelDefaults?: boolean;
  readonly cliCommand?: string;
  readonly usesInheritedModel?: boolean;
  /** Lists resumable conversations. With a reference, reads its recent history too. */
  cli?(options: CliOptions, reference?: string): Promise<CliConversation[]>;
  readonly setup?: {
    install?: AgentInstall;
    signIn?: {
      apiKeyArgs?: readonly string[];
      /** Providers that many people use, by the name that `{provider}` stands for. */
      commonProviders?: readonly { id: string; name: string; apiKey?: true }[];
      providers?: {
        canAdd: boolean;
        manage(
          params: ParsedParams<"agents.setupProviders">,
          program: { command: string; args: readonly string[] },
          env: AgentEnvironment,
          dataDir: string,
        ): Promise<Result<"agents.setupProviders">>;
      };
      program(
        env: AgentEnvironment,
        system?: Programs,
      ): { command: string; args: readonly string[] } | undefined;
      args: readonly string[];
    };
  };
  /** The agent's id: a lowercase ASCII word of 1 to 64 characters. */
  readonly id: string;
  /** The agent's name, for people. */
  readonly name: string;
  readonly canResumeInAnotherFolder?: boolean | ((options: CheckOptions) => Promise<boolean>);
  ownMcpServers?(home: string, platform?: NodeJS.Platform): Promise<OwnMcpServers>;
  projectMcpFiles?(): readonly string[];
  /** Whether it starts in a folder that is not trusted, and leaves out what the folder brings. */
  readonly startsUntrusted?: boolean;
  /** Where its agent finds skills, which are listed before it starts. */
  readonly skills?: AgentSkills;
  /**
   * The permission modes it offers, in ladder order, each once, and at least one. `auto` is
   * offered only with `enforcedBy` `agent`. The server refuses to start when an adapter breaks it.
   */
  readonly permissionModes: readonly OfferedMode[];
  readonly reopenMode?: (
    mode: PermissionMode,
  ) => { mode: PermissionMode; text: string } | undefined;
  /** Whether the agent takes what the person said to do instead with a refusal. */
  readonly takesInstead?: true;
  readonly capabilities: AdapterCapabilities;
  /**
   * Some of its models take recordings, those its model list marks with `audio`. The server then
   * takes a message with a recording, and the adapter refuses it for a model that does not.
   */
  readonly modelAudio?: boolean;
  /** One call to the agent's title model, without tools. Rejects with a message for people and ends its process on abort. */
  title?(options: TitleOptions): Promise<string>;
  /** The same for a branch's name. `instructions` say what to write about the text. */
  branchName?(options: TitleOptions & { instructions: string }): Promise<string>;
  /** `added` goes to the model after the adapter's own instructions, as instructions too. */
  pullRequestText?: GitTextOperation;
  commitText?: GitTextOperation;
  cleanUp?: (options: DictationWriterOptions) => Promise<string>;
  /**
   * The models the agent offers now, in its order, each checked by the server against the
   * protocol's schema. It starts no conversation, leaves none in the agent's own history and spends
   * no model usage. The server calls it only for an adapter whose capabilities have `models`, and
   * aborts the signal after 30 seconds.
   */
  listModels(options: CheckOptions, refresh?: boolean): Promise<readonly ReportedModel[]>;
  /** An id the agent accepts for its own default and `listModels` leaves out. */
  readonly defaultModelAlias?: string;
  /** No saved conversation, sign-in, MCP or model use. Reject with a safe diagnostic for people. */
  readLimits?(options: CheckOptions): Promise<Limits & { observed?: number }>;
  /**
   * One attempt per explicit client request. `handle` names a reset from the adapter's last
   * reading, for an adapter that reports one per credit. Reject with a safe diagnostic for people.
   */
  spendReset?(
    options: CheckOptions,
    accountKey?: string,
    handle?: string,
    requestId?: string,
  ): Promise<void>;
  /**
   * How the agent takes Whaleshark's tools: `http` when the adapter can hand its agent an HTTP MCP
   * server with a header. `http-after-proof` permits discovery only until the adapter verifies
   * the opening's permissions and activates the grant. Absent when its agent cannot take tools.
   */
  readonly tools?: "http" | "http-after-proof";
  readonly agentDesktops?: true;
  /** Its agent can start a conversation as a copy of another one: it takes `copyOf`. */
  readonly copies?: true;
  /**
   * The first turn of a copy finds nothing of the conversation in the cache of the model's
   * provider, so it costs as much as reading all of it anew.
   */
  readonly copiesStartCold?: true;
  /** Its agent can be held to the server's own tools: it takes `onlyTools`. */
  readonly onlyTools?: true;
  /**
   * Prepares a session. It may start the agent's process now or at the first turn. It rejects with
   * an error whose message is for people when the agent cannot be started.
   */
  open(options: AdapterOpenOptions): Promise<AdapterSession>;
  /**
   * Reports whether the agent can start a session now. It starts no session, no sign-in flow and
   * no MCP server, and spends no model usage. It ends its work when the signal is aborted, which
   * the server does after 10 seconds. It rejects only for a failure it did not foresee, which the
   * server reads as `unknown`.
   */
  check(
    options: CheckOptions,
    onModels?: (models: readonly ReportedModel[]) => void,
  ): Promise<AgentCheck>;
}

export interface DictationWriterOptions extends TitleOptions {
  cleanUpInstructions?: string;
  sessionId?: never;
  reference?: never;
  tools?: never;
}

export interface TitleOptions extends CheckOptions {
  model?: string;
  thinkingLevel?: string;
  instructions?: string;
  text: string;
  folder: string;
  processes: AgentProcessRecorder;
}

export interface GitTextOptions extends TitleOptions {
  added?: string;
}

type GitTextOperation = (options: GitTextOptions) => Promise<string>;

export interface CheckOptions {
  addedModelIds?: readonly string[];
  system?: Programs;
  refreshCatalogue?: boolean;
  env: AgentEnvironment;
  /** Shortens every text of the agent that the result, an error or a log line holds. */
  clean: TextCleaner;
  signal: AbortSignal;
}

export type AgentCheck =
  /**
   * With `signInUnknown`, it could not learn whether anyone is signed in. `message` is what the
   * person should know of the sign-in.
   */
  | { state: "ready"; version: string | null; signInUnknown?: true; message?: string }
  | { state: Exclude<AgentState, "ready">; version: string | null; message: string };

export interface Usage<T, Cost = T> {
  input: T;
  output: T;
  cacheRead: T;
  cacheWrite: T;
  reasoning: T | null;
  cost: Cost | null;
}

/** Cumulative costs are the SDK's decimal dollars before rounding or allocation. */
export interface UsageSoFar {
  models: (Usage<number, string> & { key: string })[];
  cost: string;
}

/** Cost is in millionths of a dollar. A result's consecutive events end with its totals. */
export type UsageEvent = Usage<number> & {
  type: "usage";
  model: string | null;
  more?: true;
  totals?: UsageSoFar;
  totalsOnly?: true;
  late?: boolean;
};

export async function prepareCopy(
  signal: AbortSignal | undefined,
  close: () => Promise<void>,
  prepare: () => Promise<void>,
) {
  if (!signal) return prepare();
  const abort = () => {
    void close().catch(() => {});
  };
  if (signal.aborted) return close();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await prepare();
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export interface AdapterOpenOptions {
  offerFolder?: OfferFolder;
  acp?: {
    choices: import("@whaleshark/protocol").AcpSelection;
    report: (
      options: import("./acp-offers.ts").Options,
      choices?: import("@whaleshark/protocol").AcpSelection,
    ) => void;
  };
  refreshCatalogue?: boolean;
  knownSkills?: ReadonlySet<string>;
  openingSignal?: AbortSignal;
  modelDefaultsFile?: string;
  readForWrite?: (path: string) => Promise<string | undefined>;
  fast?: boolean;
  /** Whether to ask the agent for the prompt it predicts the user sends next, if it can predict one. */
  promptSuggestions?: boolean;
  contextTier?: string;
  copilotAgent?: string;
  ultracode?: boolean;
  imported?: boolean;
  /** Only for an inherited choice. Continue with the current settings if restoration fails. */
  onModelFallback?: (keepModel?: boolean) => void;
  usageSoFar?: UsageSoFar;
  latestLimits?: () => Limits | null | undefined;
  sessionId: string;
  movedFrom?: (folder: string, forkOf?: string) => boolean;
  /** The folder the session runs in: its project's folder. */
  folder: string;
  mode: PermissionMode;
  /** The model to run, or null for the agent's default. */
  model: string | null;
  /** The model's thinking level, or null for the model's default. Null whenever `model` is. */
  thinkingLevel: string | null;
  /**
   * Whether the project is trusted. When it is not, the adapter starts its agent with none of the
   * agent configuration from inside the project's folder: its settings files, hooks, MCP server
   * lists, commands, skills, subagent definitions and instruction files. The user's own
   * configuration still loads. An adapter whose agent cannot run so rejects with a text for
   * people, and starts nothing.
   */
  trusted: boolean;
  /**
   * The reference the adapter reported earlier, or undefined when there is none. With one, the
   * adapter resumes that conversation; without, it starts a new one.
   */
  reference: string | undefined;
  /**
   * The conversation to start as a copy of. Only for an adapter that declares `copies`, and only
   * without `reference`. The copy knows what the agent has saved of that conversation, also while a
   * turn runs in it, and that conversation never changes. The adapter reports the copy's own
   * reference, and `conversation-gone` when there is nothing to copy. `usageSoFar` is what the
   * copied conversation had used, and the copy reports only what it uses itself. With `upTo` the
   * copy ends there. It is a point the adapter reported while that conversation, or one it is a
   * copy of, was open.
   */
  copyOf?: { reference: string; upTo?: ConversationPoint };
  /**
   * The agent may use nothing but the `preAllowed` tools of `tools`: none of its own tools, no
   * other MCP server, no hook, plugin or extension of the person or the project, whatever `mode`
   * and the agent's configuration say. Only for an adapter that declares `onlyTools`, and always
   * with `tools`. `open` then resolves only once the agent is ready for a turn and its own answers
   * have shown that it holds to this; otherwise it ends the agent and rejects with an
   * `OnlyToolsError`.
   */
  onlyTools?: true;
  /** Set at creation to suppress the agent's own title generation. */
  initialTitle?: string;
  /** Report only the first written title, even if it arrives after the first turn. */
  acceptTitle?: (title: string) => void;
  /** Present only for an adapter that declares `tools`. */
  tools?: AdapterTools;
  renewTools?: () => AdapterTools | undefined;
  /** Reports an event. The server applies one session's events strictly in this order. */
  report: (event: AdapterEvent) => void;
  /**
   * Reports something the agent wrote that the adapter could not read as an event. The server
   * counts it as a dropped event, and logs it within the same limit.
   */
  drop: (reason: string) => void;
  /** Writes a line to the raw log, for debugging only. */
  rawLog: (text: string) => void;
  log: (line: string) => void;
  /** Shortens every text of the agent that the adapter reports or logs. */
  clean: TextCleaner;
  env: AgentEnvironment;
  /** Given to every agent process the adapter starts, so that a killed server's are found. */
  processes: AgentProcessRecorder;
}

export class OnlyToolsError extends Error {
  constructor(agent: string, reason: string) {
    super(
      `Whaleshark could not make sure that ${agent} only reads here, so it did not start it: ${reason}.`,
    );
    this.name = "OnlyToolsError";
  }
}

/**
 * Whaleshark's tools for one adapter session. The adapter hands the address and the token to its
 * agent, and never on a command line, in the environment, in a file, in a log or in the user's
 * own agent configuration. The token works until release or session close and is never logged.
 */
export interface AdapterTools {
  /** Only for a pending grant. Returns false if the grant has ended. */
  activate?: () => boolean;
  /** Declare before connecting that the client never refreshes its tool list. */
  listToolsOnce?: () => void;
  /** The endpoint's address: `http://127.0.0.1:<port>/mcp`. */
  url: string;
  /** Sent by the agent as `Authorization: Bearer <token>`: 43 characters of base64url. */
  token: string;
  /** The catalogue's tools that change nothing: an agent that can pre-allow tools pre-allows them. */
  preAllowed: readonly string[];
  /**
   * The catalogue's tools that ask the person themselves in the modes `ask` and `accept-edits`: in
   * those modes, and only in those, an adapter lets their calls through without asking.
   */
  asksPerson?: readonly string[];
  servers: readonly { name: string; url: string }[];
  mcpApp?: (
    server: string,
    tool: string,
    input: unknown,
    result: Record<string, unknown>,
  ) => string | undefined;
  /** Confirms a selection once. Later calls can only withdraw servers. */
  confirmServers?: (names: readonly string[]) => void;
  /** Ends this grant early if the agent cannot take the tools. */
  release?: () => void;
}

/** Whether a tool of `asksPerson` asks in this mode, so that the agent need not ask as well. */
export function letsThrough(mode: PermissionMode): boolean {
  return mode === "ask" || mode === "accept-edits";
}

/** Code points added by the server on replay. Notes include the brief and separators between messages. */
export interface RestartContext {
  handover: number;
  notes: number;
}

export interface AdapterSession {
  readonly canResume?: boolean;
  /** A session shutting down that must be replaced before another turn. */
  readonly closing?: boolean;
  /** Resolves when a previous Stop has ended background work or shut down the process. */
  readonly stoppingBackground?: Promise<void> | undefined;
  /** A mode change waits for the turn and uses the replacement process's own opening deadline. */
  readonly replacesProcessOnModeChange?: true;
  /**
   * Starts a turn with the user's text and the message's attachments, in the order sent. The
   * server calls it only when it runs no turn, though the agent may have begun one of its own at
   * that moment, which the adapter then makes part of this turn. It calls it with attachments only of the kinds the adapter's
   * capabilities have. For both startTurn and steer, messageStart is the string index after any
   * context prepended by the server. It defaults to zero.
   */
  startTurn(
    text: string,
    attachments: readonly AdapterAttachment[],
    messageStart?: number,
    restartContext?: RestartContext,
  ): void | Promise<void>;
  /**
   * For adapters that return from startTurn before the agent confirms it. Calls started once on
   * confirmation, immediately if already confirmed. A refusal comes through the usual turn end.
   */
  whenTurnStarts?(started: () => void): void;
  /**
   * Starts a turn that compacts the conversation, reported as a `compaction` item. The server
   * calls it only for an adapter whose capabilities have `compact`, only when no turn runs.
   */
  compact(): void | Promise<void>;
  /**
   * Asks the running turn to end. The adapter reports the turn's end once the agent ended it. It
   * makes sure that the agent never acts later on a steered message it has not taken, ends what the
   * agent runs in the background, and starts no turn of the agent's own until the next `startTurn`.
   */
  interrupt(): void;
  /**
   * Stops one thing of the last `background` list by its key, and nothing else. Resolves only on
   * confirmation or failure, never rejects.
   */
  stopBackground?(key: string): Promise<SubagentStop>;
  /** For agents with stopSubagent. Resolves only on confirmation or failure, never rejects. */
  stopSubagent?(key: string): Promise<SubagentStop>;
  /** Stops asking the agent for prompt suggestions, and cancels a request for one that runs. */
  stopSuggestions?(): void;
  /**
   * Hands the user's text and the message's attachments, as `startTurn` takes them, to the
   * agent, to be taken into the running turn, and reports
   * `message-taken` with the key once the agent took it. The server calls it only for an adapter
   * whose capabilities have `steer`, only while a turn runs and after `startTurn`, and at most once
   * per key. It never throws. A turn whose adapter declares `steer` ends normally only once the
   * agent has finished with every message handed to it in the turn.
   */
  steer(
    key: string,
    text: string,
    attachments: readonly AdapterAttachment[],
    messageStart?: number,
  ): void;
  /**
   * Hands a person's answer to a request the adapter reported, by its key, to the agent. The
   * server calls it at most once per request, only while the request is open, and only after the
   * answer is committed. It never throws: when the agent can no longer take the answer, it does
   * nothing, and the turn ends as it would. An adapter whose agent never asks is never called. The
   * answer has `instead` only for an adapter with `takesInstead`.
   */
  answer(key: string, answer: Answer): void;
  /**
   * Switches the agent to a mode. The server calls it only with a mode the adapter offers, waits
   * at most 10 seconds unless the adapter replaces its process, and never calls it again for the
   * session while it runs.
   * It never rejects: an agent that refuses the mode gives `refused`, and a switch that could
   * not be made, because the agent's process ended or is closing or because the call failed for
   * a reason other than the agent refusing, gives `failed`, which narrows nothing.
   */
  setMode(mode: PermissionMode): Promise<ModeSwitch>;
  /**
   * Switches the agent's model and thinking level together, each an id from its list or null for
   * the default. The server calls it only for an adapter whose capabilities have `models`, waits at
   * most 10 seconds, and never calls it again for the
   * session while it runs. A switch during a turn
   * applies from the agent's next request to its model. It never rejects, and reports as
   * `setMode` does.
   */
  setModel(
    model: string | null,
    thinkingLevel: string | null,
    ultracode?: boolean,
    fast?: boolean,
    contextTier?: string,
    acpOptions?: import("@whaleshark/protocol").AcpSelection,
  ): Promise<ModelSwitch>;
  /**
   * Ends the agent's process and frees what the session holds. It can be called at any time and
   * more than once, never fails, and resolves once the process has ended. Items it reports
   * before it first waits and an exit notice before it resolves may still count.
   */
  close(): Promise<void>;
}

/**
 * Its file stays at `path` at least until the turn that received it ends; an adapter does not
 * rely on it after that.
 */
export interface AdapterAttachment {
  kind: AttachmentKind;
  /** For people and for the agent: it holds no `/` and no control character. */
  name: string;
  /** For an image or a recording, its media type, read from its bytes. For a file, `null`. */
  mediaType: ImageMediaType | AudioMediaType | null;
  /** In bytes. */
  size: number;
  /** The absolute path of its stored file. */
  path: string;
}

export type BackgroundEnd = "done" | "failed" | "stopped";

/** Something the agent runs beside the conversation, until `end`. */
export interface BackgroundWork {
  /** The adapter's own, unique within the adapter session. */
  key: string;
  kind: "command" | "subagent" | "other";
  /** The command, or what the agent calls it: one line of 1 to 200 characters. */
  text: string;
  /** In milliseconds since the epoch. */
  since: number;
  /** The key of the subagent's item, where it has one. */
  subagent?: string;
  canStop?: false;
  end?: { at: number; how: BackgroundEnd };
}

/**
 * A place in an agent's conversation, in the agent's own words: right before the message with this
 * id, or right after the entry with it. A string of 1 to 200 characters.
 */
export type ConversationPoint = { before: string } | { after: string };

export type SubagentStop = { outcome: "stopped" } | { outcome: "failed"; text: string };

/** `notice` tells people what the agent had to stop for the switch. */
export type ModeSwitch =
  | { outcome: "switched"; notice?: string }
  | { outcome: "refused"; text: string }
  | { outcome: "failed"; text: string };

/** `unlisted` says that the agent's process does not know the model, which a new one may. */
export type ModelSwitch =
  | Exclude<ModeSwitch, { outcome: "refused" }>
  | { outcome: "refused"; text: string; unlisted?: true };

/** A model as an adapter reports it, checked by the server against the protocol's schema. */
export type ReportedModel = Readonly<Record<string, unknown>>;

/**
 * An item's content as an adapter reports it: a kind and its fields, without `id`, `seq`, `rev`
 * or `time`. The server checks it against the protocol's schema, so its type is open here.
 */
export type ReportedContent = Readonly<Record<string, unknown>>;

export type ReportedTurnEnd =
  | { outcome: "done" }
  /** The turn failed, with a text for people. */
  | { outcome: "failed"; error: string; limit?: { resetsAt: number | null } }
  /** The agent ended the turn after an interrupt. */
  | { outcome: "interrupted" };

/** A command as an adapter reports it, checked by the server against the protocol's schema. */
export type ReportedCommand = Readonly<Record<string, unknown>>;

/** What an adapter reports, as one ordered stream per session. */
export type AdapterEvent =
  | { type: "turn-accepted" }
  | { type: "limits"; limits: ReportedLimits }
  | UsageEvent
  /** A new item, with a key of the adapter's own, unique within the session. */
  | {
      type: "item-added";
      key: string;
      content: ReportedContent;
      /** A finished step drawn from an agent message, with no tool invocation. */
      fromMark?: true;
      outputPending?: boolean;
      replacesSubagent?: string;
      omittedSubagents?: number;
      refusedByAgent?: true;
      /** A notice that the agent ended its turn without a word. */
      noAnswer?: true;
    }
  /**
   * The whole new content of an item it added. With `keepOutput`, a tool keeps the output that the
   * text appended to it has made, in place of the content's own.
   */
  | {
      type: "item-changed";
      key: string;
      content: ReportedContent;
      keepOutput?: boolean;
      /** The message or thinking text continues the streamed text instead of replacing it. */
      appendText?: boolean;
      outputPending?: boolean;
      /** The agent's own automatic check refused the step, and not a rule, a hook or the person. */
      refusedByAgent?: true;
    }
  /** Text added to the end of an item's growing text: a message's, thinking's or a tool's output. */
  | { type: "text-appended"; key: string; text: string }
  /**
   * The agent began a turn by itself, because of what it ran in the background: `after` is what
   * ended, where the adapter knows it. The turn ends as every turn does, with `own`.
   */
  | { type: "turn-started"; after?: BackgroundWork }
  /**
   * With `untaken`, the agent's process ended before it took the turn, and `exited` follows. With
   * `own`, it ends a turn that began with `turn-started`, and never one of the server's.
   */
  | ({
      type: "turn-ended";
      unavailableSkill?: true;
      usagePending?: true;
      untaken?: true;
      own?: true;
    } & ReportedTurnEnd)
  /**
   * All that the agent runs in the background, the oldest first, and the few that ended last: each
   * report replaces the one before. It comes in a turn or between turns.
   */
  | { type: "background"; works: readonly BackgroundWork[] }
  | { type: "background-files"; running: boolean }
  /**
   * The reference by which the agent can find its conversation again: an opaque string of 1 to
   * 1,024 characters, reported once the agent has recorded the conversation. A later report
   * must name the reference it replaces. The server never sends either to a client.
   */
  | { type: "reference"; reference: string; replaces?: string }
  /**
   * Where the running turn is in the conversation: `before` is right before the turn's own message,
   * and `after` is behind all that the conversation holds by now. Only from an adapter that
   * declares `copies`, always of the same kind, after the reference, and the last one of a turn counts.
   */
  | { type: "point"; point: ConversationPoint }
  /**
   * The agent could not find the conversation the reference names. The server clears the
   * reference, fails the running turn and closes the adapter session.
   */
  | { type: "conversation-gone" }
  /**
   * `details` is checked against the protocol's schema. `key` is unique within the session. With
   * `background`, something that runs in the background asks: the request outlives the turn, and may
   * come while none runs.
   */
  | ({
      type: "request";
      key: string;
      personOnly?: true;
      folderEligible?: () => boolean;
      answerLimits?: readonly AnswerLimits[];
      background?: true;
      details: ReportedContent;
    } & RequestContext)
  | { type: "request-withdrawn"; key: string }
  /**
   * The agent refused a mode during the session, with a text for people. The server stops
   * offering the mode for the agent until it restarts.
   */
  | { type: "mode-refused"; mode: PermissionMode; text: string }
  /**
   * How full the agent's context window is: `used` tokens, which may pass `limit`, of a window of
   * `limit` tokens. Only an adapter whose capabilities have `contextUsage` reports it.
   */
  | { type: "context"; used: number; limit: number }
  /**
   * The agent's whole plan: each report replaces the one before. The server puts each step on one
   * line and cuts what is past the protocol's limits.
   */
  | { type: "plan"; steps: readonly PlanStep[] }
  | { type: "message-pending"; key: string; pending: boolean }
  | { type: "message-taken"; key: string }
  | { type: "message-refused"; key: string; text: string }
  /**
   * The agent's whole list of slash commands: each report replaces the one before. Only an adapter
   * whose capabilities have `commands` reports it, at any time its agent's process is open, in a
   * turn or not.
   */
  | { type: "pi-fast-refused" }
  | { type: "pi-status"; entries: string[] }
  | { type: "commands"; commands: readonly ReportedCommand[] }
  /**
   * The prompt the agent predicts the user sends next: of the running turn, or between turns of
   * the turn that ended last. Each report replaces the one before, and empty text withdraws it.
   */
  | { type: "prompt-suggestion"; text: string }
  /** The agent's process ended. The adapter session can do nothing more. */
  | { type: "exited"; code: number | null; signal: string | null; notice?: string };

/** Per-window observation order before coalescing. Omit for immediate reports. */
export type ReportedLimits = Limits & { observations?: ReadonlyMap<string, number> };

/** What an adapter's agent takes with a message: recordings also where only some of its models do. */
export function takenKinds(adapter: Pick<AgentAdapter, "capabilities" | "modelAudio">) {
  return {
    ...adapter.capabilities,
    audio: adapter.capabilities.audio || adapter.modelAudio === true,
  };
}
