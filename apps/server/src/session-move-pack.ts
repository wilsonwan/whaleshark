import type { Programs } from "./program.ts";
import type { WorktreeFiles } from "./windows-worktree-files.ts";
import type { SessionClock } from "./timeline.ts";
import type { RunGit } from "./git-run.ts";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  networkPathError,
  type ParsedParams,
  type PermissionMode,
  type Result,
} from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { MethodError } from "./method-error.ts";

export const moveProblems = [
  "pack",
  "send",
  "unpack",
  "repository",
  "default_branch",
  "history",
  "space",
  "connection",
  "failed",
] as const;
export type MoveCause = (typeof moveProblems)[number];
export const noHistory = () =>
  new MoveProblem("The two projects have no commit in common. Choose another folder.", "history");
const descriptions = {
  pack: "The code could not be packed.",
  send: "The session could not be sent.",
  unpack: "The session could not be unpacked there.",
  repository: "The repository there is damaged or cannot be read. Check it and try again.",
  failed: "The move did not finish. Try again.",
};
export function moveFailure(
  error: unknown,
  kind: keyof typeof descriptions,
  message: string = descriptions[kind],
) {
  if (error instanceof MoveProblem) return error;
  if (error instanceof MethodError && error.message.startsWith(networkPathError))
    return new MoveProblem(error.message, kind);
  if (
    (isSystemError(error) && ["ENOSPC", "EDQUOT"].includes(error.code)) ||
    (error instanceof MethodError && error.code === errorCode.storageFull)
  )
    return new MoveProblem("There is too little space. Free some space and try again.", "space");
  return new MoveProblem(message, kind);
}

export const packingFailure = (error: unknown, code: boolean) =>
  moveFailure(error, "pack", code ? undefined : "The conversation could not be packed.");

/** Safe to show to the person. A retry needs their intervention. */
export class MoveProblem extends Error {
  override readonly name = "MoveProblem";
  readonly kind: MoveCause;
  constructor(message: string, kind: MoveCause = "failed") {
    super(message);
    this.kind = kind;
  }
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

export function keepsMoveChoice(
  confirmed: MoveOffer["wanted"],
  current: MoveOffer["wanted"] | undefined,
) {
  return (
    confirmed.model === (current?.model ?? null) &&
    confirmed.thinkingLevel === (current?.thinkingLevel ?? null) &&
    !!confirmed.fast === !!current?.fast &&
    !!confirmed.ultracode === !!current?.ultracode
  );
}

export interface MovePackingOptions {
  system?: Programs;
  windowsFiles?: WorktreeFiles;
  clock?: SessionClock;
  db: DatabaseSync;
  choose: (
    wanted: MoveOffer["wanted"] & { project: string },
    refreshed?: Set<string>,
  ) => Promise<MoveOffer["wanted"] | undefined>;
  /** As the person calls it. */
  agentName: (id: string) => string | undefined;
  /** Its name without the person's choice, for what goes to a model. */
  usualAgentName?: (id: string) => string | undefined;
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
  refreshed: Set<string>;
  ceiling: PermissionMode;
}

export const moveFeatures = { familyDetails: true, quickReplies: true };

export interface MovePacking {
  /** Run before accepting moves at startup. Removes abandoned transfers. */
  recover(): Promise<void>;
  left?(session: string): string | undefined;
  /** Inspect without taking a claim. Repository bytes estimate the extra transfer before the other computer reports its commits. */
  look(session: string, preview?: boolean): Promise<MoveLook>;
  /** Up to 3,500 commits, roots and branch tips before recent commits. */
  have(project: string): Promise<string[]>;
  /** Call under the session claim. Consume once or call close even if sending never starts. */
  pack(
    session: string,
    code: boolean,
    have: readonly string[],
    signal?: AbortSignal,
    features?: typeof moveFeatures,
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
