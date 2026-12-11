/**
 * The one interface every agent is driven through. An adapter is code in the server; its agent
 * runs as a child process. The server's side, which every adapter shares, is in `sessions.ts`.
 */
import type { AgentState, Answer } from "@whaleshark/protocol";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { AgentProcessRecorder } from "./agent-records.ts";

/** An agent the server offers, described by its adapter. */
export interface AgentAdapter {
  /** The agent's id: a lowercase ASCII word of 1 to 64 characters. */
  readonly id: string;
  /** The agent's name, for people. */
  readonly name: string;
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
  check(options: CheckOptions): Promise<AgentCheck>;
}

export interface CheckOptions {
  env: AgentEnvironment;
  signal: AbortSignal;
}

export type AgentCheck =
  | { state: "ready"; version: string | null }
  | { state: Exclude<AgentState, "ready">; version: string | null; message: string };

export interface AdapterOpenOptions {
  /** The session's id. */
  sessionId: string;
  /** The folder the session runs in: its project's folder. */
  folder: string;
  /**
   * The reference the adapter reported earlier, or undefined when there is none. With one, the
   * adapter resumes that conversation; without, it starts a new one.
   */
  reference: string | undefined;
  /** Reports an event. The server applies one session's events strictly in this order. */
  report: (event: AdapterEvent) => void;
  /**
   * Reports something the agent wrote that the adapter could not read as an event. The server
   * counts it as a dropped event, and logs it within the same limit.
   */
  drop: (reason: string) => void;
  /** Writes a line to the raw log, for debugging only. */
  rawLog: (text: string) => void;
  /** Writes a line to the server's log. */
  log: (line: string) => void;
  env: AgentEnvironment;
  /** Given to every agent process the adapter starts, so that a killed server's are found. */
  processes: AgentProcessRecorder;
}

/** A session as an adapter holds it. */
export interface AdapterSession {
  /** Starts a turn with the user's text. The server calls it only when no turn runs. */
  startTurn(text: string): void | Promise<void>;
  /** Asks the running turn to end. The adapter reports the turn's end once the agent ended it. */
  interrupt(): void;
  /**
   * Hands a person's answer to a request the adapter reported, by its key, to the agent. The
   * server calls it at most once per request, only while the request is open, and only after the
   * answer is committed. It never throws: when the agent can no longer take the answer, it does
   * nothing, and the turn ends as it would. An adapter whose agent never asks is never called.
   */
  answer(key: string, answer: Answer): void;
  /**
   * Ends the agent's process and frees what the session holds. It can be called at any time and
   * more than once, never fails, and resolves once the process has ended.
   */
  close(): Promise<void>;
}

/**
 * An item's content as an adapter reports it: a kind and its fields, without `id`, `seq`, `rev`
 * or `time`. The server checks it against the protocol's schema, so its type is open here.
 */
export type ReportedContent = Readonly<Record<string, unknown>>;

/** How a turn ended, as the adapter reports it. */
export type ReportedTurnEnd =
  /** The turn ended normally. */
  | { outcome: "done" }
  /** The turn failed, with a text for people. */
  | { outcome: "failed"; error: string }
  /** The agent ended the turn after an interrupt. */
  | { outcome: "interrupted" };

/** What an adapter reports, as one ordered stream per session. */
export type AdapterEvent =
  /** A new item, with a key of the adapter's own, unique within the session. */
  | { type: "item-added"; key: string; content: ReportedContent }
  /** The whole new content of an item it added. */
  | { type: "item-changed"; key: string; content: ReportedContent }
  /** Text added to the end of an item's growing text: a message's, thinking's or a tool's output. */
  | { type: "text-appended"; key: string; text: string }
  | ({ type: "turn-ended" } & ReportedTurnEnd)
  /**
   * The reference by which the agent can find its conversation again: an opaque string of 1 to
   * 1,024 characters, reported at most once per adapter session, and only once the agent has
   * recorded the conversation. The server stores it and never sends it to a client.
   */
  | { type: "reference"; reference: string }
  /**
   * The agent could not find the conversation the reference names. The server clears the
   * reference, fails the running turn and closes the adapter session.
   */
  | { type: "conversation-gone" }
  /**
   * The agent asks a person during the turn: `details` is an approval or a question, which the
   * server checks against the protocol's schema. `key` is the adapter's own, unique within the
   * session.
   */
  | { type: "request"; key: string; details: ReportedContent }
  /** The agent no longer waits on the request with this key. */
  | { type: "request-withdrawn"; key: string }
  /** The agent's process ended. The adapter session can do nothing more. */
  | { type: "exited"; code: number | null; signal: string | null };
