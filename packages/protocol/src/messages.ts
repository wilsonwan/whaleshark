import { z } from "zod";
import { encodeFrame, frameKind, maxFrameLength } from "./frame.ts";

/** A JSON object: never an array, null or a bare value. */
export const jsonObject = z.custom<Record<string, unknown>>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value),
  { message: "expected an object" },
);

function characters(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** A string of 1 to `max` characters, counted as Unicode code points. */
export function boundedText(max: number) {
  return z.string().refine((value) => {
    const count = characters(value);
    return count >= 1 && count <= max;
  }, `expected 1 to ${max} characters`);
}

/** An integer from 0 to 2^53 - 1, the largest that JSON readers hold exactly. */
export function safeCount() {
  return z.int().min(0).max(Number.MAX_SAFE_INTEGER);
}

const requestId = safeCount();

/** The most feature flags a hello may announce, and the longest name of one. */
export const maxFeatures = 256;
export const maxFeatureNameLength = 64;
/** The longest `app.name` and `app.version` in a hello, in characters. */
export const maxAppTextLength = 100;

/**
 * Method, event and feature names are ASCII words joined by dots. A word starts with a lowercase
 * letter and may hold digits and capital letters, as in `sessions.setMode`. Names declared in this
 * package follow it. A received name is only required to be a string, so that a name the reader
 * does not know is handled as unknown rather than as a broken message.
 */
export const namePattern = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;

export const helloSchema = z.object({
  type: z.literal("hello"),
  /** The protocol major version. */
  protocol: z.int(),
  features: z.array(boundedText(maxFeatureNameLength)).max(maxFeatures),
  app: z.object({
    name: boundedText(maxAppTextLength),
    version: boundedText(maxAppTextLength),
  }),
  /**
   * What the clock of the sender said when it sent this, in milliseconds since the epoch. A server
   * sends it, so that an app whose clock is off can tell how long ago something was. Absent from
   * older servers.
   */
  now: safeCount().optional(),
});

export const requestSchema = z.object({
  type: z.literal("request"),
  id: requestId,
  method: z.string(),
  /** Checked against the method's schema, not here: a wrong value gives `invalid_params`. */
  params: z.unknown().optional(),
  /** The work of the sender that this is a part of, as `formatTrace` writes it. Else ignored. */
  trace: z.unknown().optional(),
});

export const errorSchema = z.object({ code: z.string(), message: z.string() });

export const replySchema = z
  .object({
    type: z.literal("reply"),
    id: requestId,
    result: jsonObject.optional(),
    error: errorSchema.optional(),
  })
  .refine(
    (reply) => (reply.result === undefined) !== (reply.error === undefined),
    "expected exactly one of result and error",
  );

export const eventSchema = z.object({
  type: z.literal("event"),
  name: z.string(),
  data: jsonObject,
});

export const byeSchema = z.object({
  type: z.literal("bye"),
  reason: z.string(),
  message: z.string(),
});

export type Hello = z.output<typeof helloSchema>;
export type Request = z.output<typeof requestSchema>;
export type Reply = z.output<typeof replySchema>;
export type ReplyError = z.output<typeof errorSchema>;
export type Event = z.output<typeof eventSchema>;
export type Bye = z.output<typeof byeSchema>;
export type Message = Hello | Request | Reply | Event | Bye;
export type MessageType = Message["type"];

/** A message of any other type is ignored. */
export const messageSchemas = {
  hello: helloSchema,
  request: requestSchema,
  reply: replySchema,
  event: eventSchema,
  bye: byeSchema,
} as const;

export const conversationHeldText =
  "Another program has this conversation open. Close it there and try again.";

/** The set is open: a reader treats any other code as a failure. */
export const errorCode = {
  setupBusy: "setup_busy",
  unknownMethod: "unknown_method",
  /** The params do not match the method's schema. */
  invalidParams: "invalid_params",
  internal: "internal",
  /** The reply would not fit in one frame. */
  tooLarge: "too_large",
  /** The path, or a folder on the way to it, does not exist. So does the thing an id names. */
  notFound: "not_found",
  conflict: "conflict",
  limitReached: "limit_reached",
  /** The path is a file or anything else that is not a folder. */
  notAFolder: "not_a_folder",
  /** The user cannot list the folder, or cannot reach it. */
  permissionDenied: "permission_denied",
  /**
   * The folder cannot be used for this: its real path is not UTF-8, or, for a project, holds a
   * control character or is the data folder or inside it.
   */
  notAllowed: "not_allowed",
  trustRequired: "trust_required",
  /** A project already has this folder's real path. */
  alreadyAdded: "already_added",
  tooManyProjects: "too_many_projects",
  invalidUrl: "invalid_url",
  alreadyExists: "already_exists",
  tooManyClones: "too_many_clones",
  networkFailed: "network_failed",
  failed: "failed",
  /** A listing, an MCP sign-in or the checks of an add passed its time limit. */
  timedOut: "timed_out",
  browserUnavailable: "browser_unavailable",
  browserNotShared: "browser_not_shared",
  unknownAgent: "unknown_agent",
  /** The agent cannot start a session now: it is missing, outdated, signed out or not checked. */
  agentUnavailable: "agent_unavailable",
  /** A message was sent to a session whose turn is running. */
  sessionBusy: "session_busy",
  /** The request was answered, dismissed or cancelled already. */
  requestClosed: "request_closed",
  modeUnavailable: "mode_unavailable",
  /** The model or level is not in the agent's list, or the agent refused the switch. */
  modelUnavailable: "model_unavailable",
  tooManySessions: "too_many_sessions",
  /** Pinning or snoozing an archived session. */
  sessionArchived: "session_archived",
  /** The mission is paused, and this would start or answer something in it. */
  projectPaused: "project_paused",
  /** The session may do more than the mission allows. It can join with a lower permission mode. */
  modeTooHigh: "mode_too_high",
  /** The connection already holds its most timeline subscriptions. */
  tooManySubscriptions: "too_many_subscriptions",
  forgeUnavailable: "forge_unavailable",
  forgeSignedOut: "forge_signed_out",
  forgeBusy: "forge_busy",
  forgeFailed: "forge_failed",
  pullRequestClosed: "pull_request_closed",
  forgeConflict: "forge_conflict",
  mergeRefused: "merge_refused",
  forgeRateLimited: "forge_rate_limited",
  forgeNoPermission: "forge_no_permission",
  generationBusy: "generation_busy",
  sameBranch: "same_branch",
  notOnForge: "not_on_forge",
  /** Git is missing, older than the oldest version the server works with, or unreadable. */
  gitUnavailable: "git_unavailable",
  /** The folder is not inside a Git working tree. */
  notARepository: "not_a_repository",
  /** The server already holds its most waiting Git commands. */
  gitBusy: "git_busy",
  gitInterrupted: "git_interrupted",
  /** Git ran and failed for a reason with no code of its own. */
  gitFailed: "git_failed",
  changed: "changed",
  /** A merge, rebase, cherry-pick, revert or bisect is in progress, or files are conflicted. */
  operationInProgress: "operation_in_progress",
  /** The HEAD is detached, for a pull or a push. */
  noBranch: "no_branch",
  /** Nothing is staged, for a commit. */
  nothingToCommit: "nothing_to_commit",
  /** The branch has no upstream, for a pull. */
  noUpstream: "no_upstream",
  /** No remote can be chosen, for a fetch or a push. */
  noRemote: "no_remote",
  /** A Git hook stopped a commit or a push. */
  hookFailed: "hook_failed",
  /** Git could not sign a commit. */
  signingFailed: "signing_failed",
  /** A pull could not fast-forward because the branch and its upstream diverged. */
  diverged: "diverged",
  /** The remote refused a push. */
  rejected: "rejected",
  /** Git authentication or host verification failed, or an MCP return or exchange failed. */
  authenticationFailed: "authentication_failed",
  /** A download is already running on the machine. */
  downloadBusy: "download_busy",
  /** The data folder's file system has too little free space for a download. */
  noSpace: "no_space",
  /** A downloaded file does not have the size or the SHA-256 it is pinned to. */
  checksumMismatch: "checksum_mismatch",
  /** A download failed: the network, the reply or the file. */
  downloadFailed: "download_failed",
  wordListFull: "word_list_full",
  termExists: "term_exists",
  heardAsTaken: "heard_as_taken",
  /** The model is loaded in a running dictation. */
  dictationBusy: "dictation_busy",
  /** The speech engine failed, or its process ended. */
  engineFailed: "engine_failed",
  /** The speech engine did not answer within its time limit, and was ended. */
  engineTimeout: "engine_timeout",
  /** The chosen dictation model, or the voice detection file, is not downloaded. */
  modelMissing: "model_missing",
  cloudConsentNeeded: "cloud_consent_needed",
  cloudKeyMissing: "cloud_key_missing",
  /** A `dictation.audio` chunk's `seq` is not the one after the last: the dictation is cancelled. */
  audioOutOfOrder: "audio_out_of_order",
  /** A `files.read` of a folder, a named pipe, a socket or a device. */
  notAFile: "not_a_file",
  /** The path's real path leads outside the working folder, or into a `.git` folder. */
  outsideFolder: "outside_folder",
  /** The server already holds its most waiting file calls. */
  filesBusy: "files_busy",
  /** The session's follow-up queue, or the server's, holds its most entries. */
  queueFull: "queue_full",
  /** The agent, MCP transport or sign-in provider does not support this operation. */
  unsupported: "unsupported",
  /** A `sessions.unqueue` of an entry already handed to the agent. */
  alreadySent: "already_sent",
  /** The fetch before a worktree's creation failed or passed its time limit. */
  fetchFailed: "fetch_failed",
  /** A new branch's given name is not valid as Git checks it. */
  invalidBranch: "invalid_branch",
  branchExists: "branch_exists",
  /** No terminal host could be started or reached. */
  terminalsUnavailable: "terminals_unavailable",
  /** The target or the machine already holds its most terminals. */
  tooManyTerminals: "too_many_terminals",
  /** The connection or the server already holds its most terminal transfers. */
  tooManyAttachments: "too_many_attachments",
  /** The terminal already holds its most input, or the server its most waits, and took none. */
  terminalBusy: "terminal_busy",
  /** The terminal is not running, so it takes no input or resize, and a lost one has no screen. */
  terminalExited: "terminal_exited",
  /** A newer `files.search` on the same connection replaced this one. */
  superseded: "superseded",
  /** The connection or the server already holds its most open uploads. */
  tooManyUploads: "too_many_uploads",
  /**
   * The attachments would pass their store's limit with nothing left that may be removed, or the
   * disk is full.
   */
  storageFull: "storage_full",
  pageRemoved: "page_removed",
  worktreeMissing: "worktree_missing",
  worktreeRemoved: "worktree_removed",
  busy: "busy",
} as const;

/** The set is open: a reader treats any other as a closing. */
export const byeReason = {
  /** The peer's protocol major version differs from this side's. */
  incompatible: "incompatible",
  /** The peer broke the rules of the stream or the envelope. */
  protocolError: "protocol_error",
  /** The peer did not send a valid hello in time. */
  helloTimeout: "hello_timeout",
  /** The server already has its maximum number of connections. */
  busy: "busy",
  stopping: "stopping",
  pairingEnded: "pairing_ended",
} as const;

export type ParsedMessage =
  | { kind: "message"; message: Message }
  /** A message of a type this version does not know. It is ignored. */
  | { kind: "unknown_type"; type: string }
  /** The frame breaks the rules: the reader sends `bye` with `protocol_error` and closes. */
  | { kind: "invalid"; problem: string };

// `ignoreBOM` keeps a byte order mark as a character, which JSON then refuses.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/**
 * Reads the body of a message frame: UTF-8 text with one JSON object that has a string `type`,
 * then validated against the schema of its type. Unknown fields are dropped. A problem is
 * described without quoting the message's content.
 */
export function parseMessage(body: Uint8Array): ParsedMessage {
  let text: string;
  try {
    text = decoder.decode(body);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { kind: "invalid", problem: "a message is not valid UTF-8" };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { kind: "invalid", problem: "a message is not valid JSON" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { kind: "invalid", problem: "a message is not a JSON object" };
  }
  const type: unknown = (value as { type?: unknown }).type;
  if (typeof type !== "string") {
    return { kind: "invalid", problem: "a message has no string type" };
  }
  if (!Object.hasOwn(messageSchemas, type)) return { kind: "unknown_type", type };
  const parsed = messageSchemas[type as MessageType].safeParse(value);
  if (!parsed.success) {
    return {
      kind: "invalid",
      problem: `a ${type} message is invalid: ${describeIssue(parsed.error)}`,
    };
  }
  return { kind: "message", message: parsed.data };
}

/** The first problem zod found, as its path and what was expected there. */
export function describeIssue(error: z.ZodError, root = ""): string {
  const issue = error.issues[0];
  if (!issue) return "it does not match its schema";
  return `${formatPath(root, issue.path)}: ${issue.message}`;
}

/** A path such as `params.items[2].name`, or `(the message)` for the root itself. */
export function formatPath(root: string, path: readonly PropertyKey[]): string {
  let text = root;
  for (const key of path) {
    if (typeof key === "number") text += `[${key}]`;
    else text += text === "" ? String(key) : `.${String(key)}`;
  }
  return text === "" ? "(the message)" : text;
}

/** Encodes a message as a message frame. Throws a RangeError when it is over the frame limit. */
export function encodeMessage(message: Message, limit = maxFrameLength): Uint8Array {
  return encodeFrame(frameKind.message, encoder.encode(JSON.stringify(message)), limit);
}
