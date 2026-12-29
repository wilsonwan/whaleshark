import {
  attachmentsUploadParamsSchema,
  describeIssue,
  errorCode,
  maxAudioBytes,
  maxConnectionUploads,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxStoredAttachmentBytes,
  type AgentCommand,
  type Attachment,
  type ImageMediaType,
} from "@whaleshark/protocol";
import { decodeWav, durationOf } from "../dictation/wav";
import type { AgentCapabilities, SessionSource } from "./data";
import {
  alreadySentText,
  appFailures,
  expiredAttachmentText,
  failed,
  ok,
  storageFullText,
  tooManyUploadsText,
  unsupportedText,
  type Outcome,
} from "./project-actions";

export const sampleCommands: AgentCommand[] = [
  { name: "edit", description: "Propose an edit to two files", hint: "<task>" },
  { name: "question", description: "Ask which checks to run", hint: null },
  { name: "long", description: "Show a long reply", hint: null },
];

export const sampleSkills: AgentCommand[] = [
  { name: "release-notes", description: "Write what changed since the last release", hint: null },
  { name: "review", description: "Look for mistakes in the changes", hint: null },
].map((skill) => ({ ...skill, skill: true, canInsertText: true }));

export const sampleSkillText = new Map([
  ["release-notes", "List the changes.\nGroup related fixes.\nKeep the summary short."],
  ["review", "Review the changes.\nCheck the tests.\nExplain any mistakes."],
]);

const samplePaths = [
  "README.md",
  "notes.txt",
  "My Notes/plan.md",
  "src/App.tsx",
  "src/notes.test.ts",
  "src/retry.ts",
  "tests/retry.test.ts",
];

function matches(text: string, query: string) {
  let start = 0;
  for (const character of query) {
    const found = text.indexOf(character, start);
    if (found === -1) return false;
    start = found + character.length;
  }
  return true;
}

export function sampleMatches(query: string, paths: readonly string[] = samplePaths) {
  const lower = query.toLowerCase();
  const rank = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    if (name.startsWith(lower)) return 0;
    return matches(name, lower) ? 1 : 2;
  };
  return paths
    .filter((path) => matches(path.toLowerCase(), lower))
    .sort((a, b) => rank(a) - rank(b) || a.length - b.length || (a < b ? -1 : 1));
}

function imageType(bytes: Uint8Array): ImageMediaType | null {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  return null;
}

const mebibytes = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;

type UploadState = "pending" | "queued" | "sent";
const pendingLifetime = 60 * 60_000;

export function mockUploads(limit: number) {
  const uploads = new Map<string, { file: Attachment; state: UploadState; since: number }>();
  let storedBytes = 0;
  let uploading = 0;
  let next = 0;

  function mark(files: readonly Attachment[], state: UploadState) {
    for (const file of files) {
      if (!uploads.has(file.id)) storedBytes += file.size;
      uploads.set(file.id, { file, state, since: Date.now() });
    }
  }

  function makeRoom(size: number) {
    const fits = () => uploads.size < limit && storedBytes + size <= maxStoredAttachmentBytes;
    if (fits()) return true;
    for (const [id, { file, state, since }] of uploads) {
      if (state === "sent" || (state === "pending" && Date.now() - since > pendingLifetime)) {
        storedBytes -= file.size;
        uploads.delete(id);
        if (fits()) return true;
      }
    }
    return false;
  }

  const kept = new Map<string, Uint8Array<ArrayBuffer>>();
  const upload: SessionSource["upload"] = async (name, bytes, signal, asFile) => {
    const size = "size" in bytes ? bytes.size : bytes.byteLength;
    const params = attachmentsUploadParamsSchema.safeParse({ name, size, transfer: 1 });
    if (!params.success)
      return failed(describeIssue(params.error, "params"), errorCode.invalidParams);
    if (uploading >= maxConnectionUploads)
      return failed(tooManyUploadsText, errorCode.tooManyUploads);
    uploading++;
    await Promise.resolve();
    uploading--;
    if (signal.aborted) return failed(appFailures.connection_lost);
    if (!makeRoom(size)) return failed(storageFullText, errorCode.storageFull);
    const mediaType = asFile
      ? null
      : imageType("size" in bytes ? new Uint8Array(await bytes.slice(0, 12).arrayBuffer()) : bytes);
    if (mediaType && size > maxImageBytes) {
      return failed(`An image is at most ${mebibytes(maxImageBytes)}`, errorCode.invalidParams);
    }
    let id: string;
    do id = `upload-${++next}`;
    while (uploads.has(id));
    const attachment: Attachment = {
      id,
      name: name.replace(/[/\p{Cc}]/gu, "_"),
      kind: mediaType ? "image" : "file",
      mediaType,
      size,
    };
    mark([attachment], "pending");
    if (asFile)
      kept.set(
        id,
        "size" in bytes ? new Uint8Array(await bytes.arrayBuffer()) : Uint8Array.from(bytes),
      );
    if (mediaType && "size" in bytes) pictures.set(id, URL.createObjectURL(bytes));
    else if (mediaType && "byteLength" in bytes) {
      const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
      pictures.set(id, `data:${mediaType};base64,${btoa(text)}`);
    }
    return ok(attachment);
  };

  const pictures = new Map<string, string>();
  const readPicture: SessionSource["readPicture"] = async (_session, { id }) => {
    const url = pictures.get(id);
    return url ? ok(url) : failed("This session has no such picture.", errorCode.notFound);
  };

  const readVideo: SessionSource["readVideo"] = async () =>
    failed("This session has no such video.", errorCode.notFound);

  const recordings = new Map<string, Uint8Array>();
  const uploadRecording: SessionSource["uploadRecording"] = async (name, bytes, signal) => {
    if (bytes.byteLength > maxAudioBytes)
      return failed(`A recording is at most ${mebibytes(maxAudioBytes)}`, errorCode.invalidParams);
    const samples = decodeWav(bytes);
    if (!samples) return failed("A recording is a WAV file", errorCode.invalidParams);
    const stored = await upload(name, bytes, signal);
    if (!stored.ok) return stored;
    const attachment: Attachment = {
      ...stored.value,
      kind: "audio",
      mediaType: "audio/wav",
      durationMs: durationOf([samples]),
    };
    mark([attachment], "pending");
    recordings.set(attachment.id, bytes);
    return ok(attachment);
  };
  const readRecording: SessionSource["readRecording"] = async (id) => {
    const bytes = recordings.get(id);
    return bytes
      ? ok(bytes)
      : failed(`No recording has the id ${JSON.stringify(id)}`, errorCode.notFound);
  };

  function check(ids: string[], takes: AgentCapabilities): Outcome<Attachment[]> {
    const files: Attachment[] = [];
    let used = false;
    for (const [i, id] of ids.entries()) {
      if (ids.indexOf(id) !== i) {
        return failed(
          `The message names the attachment ${JSON.stringify(id)} twice`,
          errorCode.invalidParams,
        );
      }
      const stored = uploads.get(id);
      if (!stored || (stored.state === "pending" && Date.now() - stored.since > pendingLifetime)) {
        return {
          ok: false,
          failure: { attachment: id, message: expiredAttachmentText, code: errorCode.notFound },
        };
      }
      files.push(stored.file);
      if (stored.state !== "pending") used = true;
    }
    if (used) return failed(alreadySentText, errorCode.alreadySent);
    if (files.reduce((sum, file) => sum + file.size, 0) > maxMessageAttachmentBytes) {
      return failed(
        `The attachments of a message are at most ${mebibytes(maxMessageAttachmentBytes)} together`,
        errorCode.invalidParams,
      );
    }
    if (
      files.some((file) =>
        file.kind === "image" ? !takes.images : file.kind === "audio" ? !takes.audio : !takes.files,
      )
    ) {
      return failed(unsupportedText, errorCode.unsupported);
    }
    return ok(files);
  }

  /** The bytes of an upload that was sent as a file whatever they are. */
  const bytesOf = (id: string) => kept.get(id);

  return { upload, uploadRecording, readRecording, readPicture, readVideo, check, mark, bytesOf };
}
