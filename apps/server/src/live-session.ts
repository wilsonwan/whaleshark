import type { NewsDelivery } from "./missions/link.ts";
import type {
  Forwarded,
  ItemContent,
  NamedThreads,
  QuoteLink,
  Result,
  SessionContext,
  SessionHold,
  SessionLine,
  SessionState,
  StartedSuggestion,
} from "@whaleshark/protocol";
import type { LeftOff } from "./cut-off.ts";
import type { StoppedBy } from "./turn-outcome.ts";
import type { AdapterSession, BackgroundWork, ConversationPoint, ModelSwitch } from "./adapter.ts";
import { SessionBackground } from "./session-background.ts";
import type { StoredAttachment } from "./attachments/store.ts";
import type { GoBack } from "./pages/pages.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { MethodError } from "./method-error.ts";
import { TurnRecord } from "./record/turns.ts";
import type { OpenRequest, RefusalRequest, StoredClosing } from "./requests.ts";
import type { QueuedEntry, SessionRecord } from "./session-store.ts";
import { Timeline } from "./timeline.ts";
import type { RequestFiles } from "./files-together.ts";
import { LineFeed } from "./session-line.ts";
import type { Together, Words } from "./missions/together.ts";
import { StepText } from "./session-line-text.ts";
import type { Head, WentBack } from "./going-back/store.ts";
import { TimelineFeed } from "./timeline-feed.ts";
import type { UsageTurn } from "./usage/history.ts";

/** Who asks something new of a session. */
export type Writer = "person" | "schedule" | { session: string };

/** What the server gives an agent as a turn. */
export type GivenInput =
  | {
      kind: "message";
      automatic?: "limit-reset" | "schedule" | "job-ended" | "watch" | "restart" | "mission";
      news?: NewsDelivery["news"];
      begins?: NewsDelivery["begins"];
      watch?: WatchDelivery;
      automaticId?: string;
      access?: { instructions: string };
      accepted?: () => void;
      origin?: QueuedEntry["origin"];
      /** Left out when the session only goes on with what it had begun, or took this before. */
      asks?: Writer;
      report?: string;
      key?: string;
      replacingDenial?: boolean;
      /** What the person answered to the question about a refused step, which it closes. */
      refusalAnswer?: StoredClosing;
      quotes?: QuoteLink[];
      /** The coordinator of a project passed on the words of the person. */
      forwarded?: Forwarded;
      /** A thread of a project begins with it, which was a suggestion. */
      suggestion?: StartedSuggestion;
      /** What it goes on with, when the server itself did not restart. */
      left?: LeftOff;
      text: string;
      attachments: readonly StoredAttachment[];
    }
  | { kind: "compact"; again?: { words?: string } };

/** `own` is a turn that the agent began by itself. */
export type TurnInput = GivenInput | { kind: "own"; after?: BackgroundWork };

export type SwitchKind = "mode" | "model";

/** Where the conversation ends, and what its agent goes on from. */
export interface Cut {
  from: number;
  head: Head;
  /** Whether nothing is left in the conversation. */
  start: boolean;
  files?: WentBack["files"];
}

export const cutting = Symbol("cutting");

export interface Switch {
  kind: SwitchKind;
  value: string;
  target: string;
  run(adapter: AdapterSession): Promise<ModelSwitch>;
  store(): void;
  refused(text: string): MethodError;
}

export interface Turn {
  queuedMessage?: { text: string; files: string[]; quotes?: QuoteLink[] };
  quickMessages?: Set<string>;
  /** Where the person writes to the coordinator of a project: what goes with the first message. */
  together?: Together;
  /** The messages that automations sent into it before its agent started. */
  joined?: Set<string>;
  browserActions?: AbortController;
  move?: () => Promise<Result<"sessions.moveToWorktree">>;
  handover?: number;
  /** The last point the agent gave in this turn. */
  point?: ConversationPoint;
  copyWaiters?: Set<() => void>;
  /** The files may be newer than what the agent knows after its conversation went back. */
  filesNewer: boolean;
  /** What a restart cut off, for an agent that is told with the message of someone else. */
  cutOff?: { text: string; attachments: StoredAttachment[] };
  /** What the person sent before and no agent got, which stands before the message of this turn. */
  missed?: Words | undefined;
  /** What the person sent stays noted as missed until the agent shows that it has it. */
  mayMiss?: boolean;
  /** The go-backs the agent was told of in this turn, by the queued message that told it or `start`. */
  told: Map<string, GoBack[]>;
  /** The threads that its messages name, found when each was handed over: `start` or a queue id. */
  names: Map<string, NamedThreads | undefined>;
  run?: { id: string; seq: number; time: number };
  firstSeq: number;
  messageSeq?: number;
  compact: boolean;
  /** The agent is given what it has to know of its project with the message that began the turn. */
  briefed?: true;
  firstChildTurn: boolean;
  firstTitle?: { title: string; message?: string };
  stop?: {
    done: Promise<void>;
    resolve: () => void;
    timer: unknown;
    /** What stopped it, when it was not the person. */
    by?: StoppedBy;
    /** Whether it ended as stopped, and not by itself just before. */
    isCut?: boolean;
  };
  requests: Map<string, OpenRequest>;
  requestKeys: Set<string>;
  /** When it started, moved on by the time it waited for the person. */
  workingSince: number;
  askedAt?: number;
  waitingForSetup?: boolean;
  preparing: boolean;
  /** Told once whether the new agent has it, or why it could not start. */
  begun?: (failure?: string) => void;
  startedIn?: AdapterSession;
  /** What an agent of an earlier turn was given and has not reacted to yet. */
  untaken?: GivenInput;
  /** The agent began it by itself. */
  own: boolean;
  /** It began with news for a coordinator, which may well have nothing to say to it. */
  beganWithNews: boolean;
  suggestion?: string;
  /** The last step that the agent's own check refused, until the agent goes on in another way. */
  refused?: ItemContent;
  step: StepText;
  record: TurnRecord;
}

export function worksOn(turn: Turn, now: number) {
  if (turn.requests.size > 0 || turn.askedAt === undefined) return;
  turn.workingSince += now - turn.askedAt;
  turn.askedAt = undefined;
}

/** How long the turn worked by now, without the time it waited for the person. */
export const worked = ({ workingSince, askedAt = Infinity }: Turn, now: number) =>
  Math.max(0, Math.min(now, askedAt) - workingSince);

export const scopesOf = (live: Live): RequestScope[] =>
  [live.replacement ?? live.turn, live.beside].filter((scope) => scope !== undefined);

export const openRequests = (live: Live): OpenRequest[] =>
  scopesOf(live).flatMap(({ requests }) => [...requests.values()]);

export const refusalRequest = (live: Live): RefusalRequest | undefined =>
  [...(live.beside?.requests.values() ?? [])].find((request) => "refused" in request);

export const hasAgentRequests = (live: Live): boolean =>
  openRequests(live).some((request) => !("refused" in request));

/** The state of the session without the question about a refused step, which holds nothing up. */
export const stateBehindRefusal = (live: Live): SessionState =>
  live.beside && refusalRequest(live) && !hasAgentRequests(live)
    ? live.beside.state
    : live.record.state;

/** Whether its turn only waits for answers to questions, and nothing else is at work or queued. */
export const onlyAsks = ({ turn, replacement, beside, queue, timeline }: Live): boolean =>
  !!turn?.requests.size &&
  [...turn.requests.values()].every(({ kind }) => kind === "question") &&
  !replacement?.requests.size &&
  !beside?.requests.size &&
  !queue.length &&
  !timeline.hasRunningSubagent();

export const worksOrRuns = (live: Live) =>
  live.turn !== undefined ||
  live.hold !== undefined ||
  live.unconfirmedCommands === true ||
  live.background.running.length > 0;

export interface WrittenRequest {
  id: string;
  seq: number;
  at: number;
  line: string;
  files?: RequestFiles;
  next: SessionRecord;
}

export type RequestScope = Pick<Turn, "requests" | "requestKeys" | "stop"> & {
  record?: TurnRecord;
};

/** Requests that need no turn, and the state the session has without them while none runs. */
export type RestingScope = RequestScope & { state: SessionRecord["state"] };

type RecordedUsageTurn = UsageTurn & { record: TurnRecord };

export interface Live {
  removedPin?: number;
  renameVersion?: number;
  /** The message on its way that takes the place of an earlier one. */
  replacing?: { key?: string; done: Promise<Record<string, never>> };
  record: SessionRecord;
  timeline: Timeline;
  feed: TimelineFeed;
  adapter?: AdapterSession;
  closingForRestart?: Pick<AdapterSession, "close">;
  opening?: { done: Promise<AdapterSession | undefined>; cancel: () => void };
  generation: number;
  /** The process of the agent that was opened last. */
  agentProcess?: number;
  turn?: Turn;
  replacingProcess?: Promise<ModelSwitch>;
  replacement?: RestingScope;
  /** What asks from the background. */
  beside?: RestingScope;
  background: SessionBackground;
  unconfirmedCommands?: boolean;
  piStatus?: string[];
  /** Runs until what ended in the background is no longer written down. */
  forgetTimer?: unknown;
  /** How often in a row the agent could not start fresh for the same waiting message. */
  freshFailures?: number;
  keptBackground?: SessionBackground["unfinished"];
  /** When a turn last ended that the agent did not begin by itself. */
  restedAt?: number;
  /** The agent began the turn that ended last by itself. */
  restsAfterOwnTurn: boolean;
  usageTurn?: RecordedUsageTurn;
  pendingResult?: RecordedUsageTurn;
  drops: number;
  referenceReported: boolean;
  idleTimer?: unknown;
  hops: number;
  stopVersion: number;
  /** The person starts its agent again. */
  restart?: {
    /** Whether a turn ran, which this cuts off. */
    isCut: boolean;
    /** Settles once the old agent ended. */
    ended: Promise<void>;
    /** Whether the turn after it has begun, or why it could not. */
    begun?: Promise<string | undefined>;
  };
  /** What a restart cut off, when the agent could not start again. */
  unrestarted?: LeftOff;
  switching: Set<SwitchKind>;
  stoppingSubagents: Map<string, () => void>;
  /** Whether the last look into its folder found nothing that needs trust. */
  needsNoTrust?: boolean;
  /** Why the agent closes when its turn ends, if it does. */
  closeAfterTurn: string | undefined;
  closingGeneration?: number;
  queue: QueuedEntry[];
  unwrittenContext?: { figure: SessionContext; timer: unknown };
  hold?: SessionHold & { timer: unknown; adapterGeneration: number };
  secrets: GivenSecrets;
  pageCalls: Map<unknown, number>;
  suggestion?: string;
  line: LineFeed;
  /** The line of the state its last turn ended in, once read. */
  restingLine?: { state: SessionState; line: SessionLine | null };
}

export const watchDelivery = Symbol("watch");
export interface WatchDelivery {
  number: string;
  check: () => void;
  accepted: (entry?: string, turn?: number) => void;
}
export const jobDelivery = Symbol("job-ended");
export interface JobDelivery {
  message: () => string;
  id: string;
  accepted: () => void;
  check: () => void;
}

const automaticCauses = {
  "limit-reset": "limit_reset",
  schedule: "schedule",
  "job-ended": "job",
  watch: "watch",
  restart: "restart",
  mission: "session",
} as const;

export function causeOf(input: TurnInput) {
  if (input.kind === "compact") return "compact";
  if (input.kind === "own") return "background";
  if (input.automatic) return automaticCauses[input.automatic];
  return input.origin || input.report !== undefined ? "session" : "message";
}
