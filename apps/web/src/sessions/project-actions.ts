import {
  clientPathSchema,
  errorCode,
  folderNameSchema,
  isTitle,
  projectNameSchema,
  type FolderEntry,
  type FoldersListResult,
} from "@whaleshark/protocol";

/*
  A failure carries a message for people: the server's own, or the app's when the app could not
  get an answer.
*/

export type FolderListing = FoldersListResult;
export type { FolderEntry };
export { entryPath } from "@whaleshark/protocol";

/** What went wrong, for people. `code` is the server's error code, when it gave one. */
export interface Failure {
  message: string;
  code?: string;
  attachment?: string;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; failure: Failure };

export interface ListFolderParams {
  /** The folder to list: an absolute path, `~`, or a path that starts with `~/`. Home when missing. */
  path?: string;
  /** Whether to list folders whose names start with `.`. */
  hidden: boolean;
}

export const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
export const failed = <T>(message: string, code?: string): Outcome<T> => ({
  ok: false,
  failure: code === undefined ? { message } : { message, code },
});

export const archivedFolderText =
  "This folder is archived. Choose another folder or bring this one back before sending.";

export const appFailures = {
  not_connected: "The app is not connected to the server, so it cannot do this now",
  connection_lost: "The connection to the server was lost before it answered",
  timeout: "The server did not answer in time",
  invalid: "The app could not read the server's answer",
} as const;

const uncertain: readonly string[] = [
  appFailures.timeout,
  appFailures.connection_lost,
  appFailures.invalid,
];

/** Whether the message may have arrived all the same. */
export const mayHaveArrived = ({ message }: Failure) => uncertain.includes(message);

export const queueFullText = "The queue is full. Wait for a reply, or remove a queued message.";
export const alreadySentText = "That message was already sent to the agent.";
export const leftQueueText = "That message is no longer waiting.";
export const unsupportedText = "The agent does not offer this.";

export const expiredAttachmentText = "An attachment has expired. Attach it again.";
export const tooManyUploadsText = "Too many uploads at once. Try again when one finishes.";
export const storageFullText = "The server has no room for this attachment.";

export const failureTexts: Readonly<Record<string, string>> = {
  [errorCode.queueFull]: queueFullText,
  [errorCode.alreadySent]: alreadySentText,
  [errorCode.unsupported]: unsupportedText,
  [errorCode.tooManyUploads]: tooManyUploadsText,
  [errorCode.storageFull]: storageFullText,
};

export const titleRule = "A session's title is 1 to 100 characters, with no control characters";

/** A session's new title, trimmed, or the failure for a title the server would refuse. */
export function checkTitle(title: string): { title: string } | { failure: Failure } {
  const trimmed = title.trim();
  return isTitle(trimmed)
    ? { title: trimmed }
    : { failure: { message: titleRule, code: errorCode.invalidParams } };
}

export const pathRule = "Type a full path: one that starts with / or ~";
export const nameRule = "A folder's name is 1 to 100 characters, with no control characters";

/** A failure for a path the server would refuse to read, or undefined for a path it takes. */
export function checkPath(path: string): Failure | undefined {
  return clientPathSchema.safeParse(path).success
    ? undefined
    : { message: pathRule, code: errorCode.invalidParams };
}

export const folderNameRule =
  "Choose another name. It cannot contain a slash or start with a dash, and it cannot be very long.";

/** A new folder's name, trimmed. One of the two is null. */
export function checkFolderName(
  name: string,
): { name: string; problem: null } | { name: null; problem: string } {
  const parsed = folderNameSchema.safeParse(name.trim());
  return parsed.success
    ? { name: parsed.data, problem: null }
    : { name: null, problem: folderNameRule };
}

/** A project's new name, trimmed, or the failure for a name the server would refuse. */
export function checkName(name: string): { name: string } | { failure: Failure } {
  const parsed = projectNameSchema.safeParse(name);
  return parsed.success
    ? { name: parsed.data }
    : { failure: { message: nameRule, code: errorCode.invalidParams } };
}
