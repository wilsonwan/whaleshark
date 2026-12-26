import type { RunGit } from "./git-run.ts";
import type { DatabaseSync } from "node:sqlite";
import type { ParsedParams, PermissionMode, Result } from "@whaleshark/protocol";

/** Safe to show to the person. A retry needs their intervention. */
export class MoveProblem extends Error {
  override readonly name = "MoveProblem";
}

type Inspection = Result<"sessions.inspectMove">;
export type MoveLook =
  | Extract<Inspection, { state: "refused" }>
  | (Extract<Inspection, { state: "ready" }> & {
      contents: {
        items: number;
        attachments: number;
        proofs: number;
        pages: number;
        queued: number;
        subagents: number;
        pulls: number;
        issues: number;
      };
    });
export type MoveOffer = ParsedParams<"sessions.expectMove">;

export interface MovePackingOptions {
  db: DatabaseSync;
  agentName: (id: string) => string | undefined;
  log: (line: string) => void;
  git: RunGit;
  dataDir: string;
  worktreeFolder: () => string;
  projectFolder: (project: string) => string;
  /** Exclude the caller’s own move claim from changing. Use the current guest permissions. */
  live: (session: string) => {
    changing: boolean;
    question: boolean;
    turn: boolean;
    terminals: number;
    previews: number;
    background: number;
    guestCanWrite: boolean;
  };
  now: () => number;
}

export interface IncomingMove extends Omit<MoveOffer, "wanted"> {
  /** Stable local id of the redeemed ticket, never the ticket secret. */
  id: string;
  name: string;
  chosen: MoveOffer["wanted"];
  ceiling: PermissionMode;
}

export interface MovePacking {
  /** Run before accepting moves at startup. Removes abandoned transfers. */
  recover(): Promise<void>;
  /** Inspect without taking a claim. Repository bytes estimate the extra transfer before the other computer reports its commits. */
  look(session: string): Promise<MoveLook>;
  /** Up to 3,500 commits, roots and branch tips before recent commits. */
  have(project: string): Promise<string[]>;
  /** Call under the session claim. Consume once or call close even if sending never starts. */
  pack(
    session: string,
    code: boolean,
    have: readonly string[],
    signal?: AbortSignal,
  ): Promise<{
    bytes: number;
    stream: AsyncIterable<Uint8Array>;
    close(): Promise<void>;
  }>;
  /** False for insufficient space. Throws MoveProblem if code needs a repository. */
  space(project: string, bytes: number, code: boolean): Promise<boolean>;
  /** Stage a redeemed offer privately. Use the exact packed byte count. */
  receive(
    move: IncomingMove,
    stream: AsyncIterable<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Commit once and return the local session id for publication, also on retry. */
  finish(id: string): Promise<string>;
  /** Look up the durable receipt after a disconnect. */
  finished(id: string): string | undefined;
  /** Cancel or discard a partial transfer. A committed session is unaffected. */
  discard(id: string): Promise<void>;
}
