import type { PastedText } from "./paste";
import { withNotes } from "./excerpts";
import { tooLong } from "./length";
import { begin } from "../update/current";
import {
  type Attachment,
  maxAttachmentNameLength,
  maxConnectionUploads,
  maxDataBytes,
  maxFileBytes,
  largeAttachmentLimits,
  legacyAttachmentLimits,
  maxMessageAttachments,
} from "@whaleshark/protocol";
import {
  type AgentCapabilities,
  type SessionSource,
  type Outcome,
  appFailures,
  hasFeature,
  failed,
} from "../sessions";
import { pictureBudget, smallerPicture } from "./picture";
import { cut } from "../ui/cut";
import { usableChips, type Chip, type Draft, type FileInfo } from "./drafts";

export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const mib = bytes >= 1024 * 1024;
  const value = bytes / (mib ? 1024 * 1024 : 1024);
  return `${value.toLocaleString("en-GB", { maximumFractionDigits: 1 })} ${mib ? "MiB" : "KiB"}`;
}

export function limitsFor(source: SessionSource) {
  return hasFeature(source.getConnection(), "large-attachments")
    ? largeAttachmentLimits
    : legacyAttachmentLimits;
}

export function attachmentLimit(
  all: readonly Chip[],
  adding?: number,
  limits = largeAttachmentLimits,
) {
  const { count, messageBytes } = limits;
  const chips = usableChips(all);
  if (chips.length + (adding === undefined ? 0 : 1) > count)
    return `A message takes at most ${count} attachments.`;
  if (chips.reduce((sum, chip) => sum + chip.file.size, adding ?? 0) > messageBytes)
    return `The limit for a message is ${sizeText(messageBytes)}.`;
  for (const { file } of chips) {
    const limit = file.kind === "image" ? limits.imageBytes : limits.fileBytes;
    if (file.size > limit) return file.name + " exceeds " + sizeText(limit) + ".";
  }
  return undefined;
}

export function blockedBy(
  all: readonly Chip[],
  chosen?: AgentCapabilities,
  source?: SessionSource,
) {
  const chips = usableChips(all);
  if (all.some((chip) => chip.state === "gone" && chip.paste))
    return "Try uploading the pasted text again or remove it.";
  if (all.some((chip) => chip.state === "gone")) return "Reattach or remove the missing files.";
  if (chips.some((chip) => chip.state === "uploading")) return "Waiting for uploads";
  if (chips.some((chip) => chip.state === "failed")) return "Remove the attachments that failed";
  if (chosen && !chosen.audio && chips.some(({ file }) => file.kind === "audio"))
    return "Turn the recording into text or remove it, or choose a model that hears recordings.";
  if (
    chosen &&
    chips.some(({ file }) =>
      file.kind === "image" ? !chosen.images : file.kind === "file" && !chosen.files,
    )
  ) {
    return "Choose an agent that takes these attachments or remove them.";
  }
  return attachmentLimit(chips, undefined, source && limitsFor(source));
}

export function fileKind(type: string) {
  return type.startsWith("image/") ? "image" : "file";
}

function refusal(file: FileInfo, capabilities: AgentCapabilities, limit: number) {
  if (!file.name || /[\\/]/u.test(file.name)) return "Choose a file name without a path.";
  if (Array.from(file.name).length > maxAttachmentNameLength)
    return `A name can have at most ${maxAttachmentNameLength} characters.`;
  const image = file.kind === "image";
  if (file.size > limit)
    return `The limit for ${image ? "an image" : "a file"} is ${sizeText(limit)}.`;
  if (image ? !capabilities.images : !capabilities.files)
    return `The agent does not take ${image ? "images" : "files"}.`;
  return null;
}

interface UploadQueue {
  connection: string;
  active: number;
  waiting: Set<() => void>;
}

const queues = new WeakMap<SessionSource, UploadQueue>();

function connectionOf(source: SessionSource) {
  const status = source.getConnection();
  if (status.source === "sample") return "sample";
  const { state } = status;
  return state.state === "connected" ? `${state.machine}:${state.connection}` : "";
}

export async function withUploadSlot(
  source: SessionSource,
  signal: AbortSignal,
  run: () => Promise<Outcome<Attachment>>,
): Promise<Outcome<Attachment>> {
  const connection = connectionOf(source);
  let queue = queues.get(source);
  if (!queue || queue.connection !== connection) {
    queue = { connection, active: 0, waiting: new Set() };
    queues.set(source, queue);
  }
  if (signal.aborted) return failed(appFailures.connection_lost);
  if (queue.active >= maxConnectionUploads) {
    const { waiting } = queue;
    const acquired = await new Promise<boolean>((resolve) => {
      const finish = (ready: boolean) => {
        waiting.delete(wake);
        signal.removeEventListener("abort", cancel);
        unsubscribe();
        resolve(ready);
      };
      const cancel = () => finish(false);
      const wake = () => finish(true);
      const unsubscribe = source.subscribeConnection(() => {
        if (connectionOf(source) !== connection) cancel();
      });
      waiting.add(wake);
      signal.addEventListener("abort", cancel);
    });
    if (!acquired) return failed(appFailures.connection_lost);
  } else {
    queue.active++;
  }
  try {
    if (signal.aborted || connectionOf(source) !== connection)
      return failed(appFailures.connection_lost);
    return await run();
  } finally {
    const next = queue.waiting.values().next().value;
    if (next) next();
    else queue.active--;
  }
}

/** Uploads a file when one of the places for uploads on the connection is free. */
export async function sendFile(
  source: SessionSource,
  { name, file, size = file.size }: { name: string; file: File; size?: number },
  signal: AbortSignal,
  asFile?: boolean,
): Promise<Outcome<Attachment>> {
  const connection = connectionOf(source);
  return withUploadSlot(source, signal, async () => {
    let bytes: Uint8Array | File;
    try {
      if (size < file.size) {
        const copy = await smallerPicture(file, size, signal).catch(() => undefined);
        if (!copy)
          return failed(
            `${file.name} could not be resized to ${sizeText(size)}. Choose a smaller picture. Animations are kept intact.`,
          );
        file = copy;
        size = copy.size;
      }
      bytes = file.size > maxDataBytes ? file : new Uint8Array(await file.arrayBuffer());
    } catch {
      return failed(asFile ? unreadable : `${unreadable} Attach it again.`);
    }
    if (signal.aborted || connectionOf(source) !== connection)
      return failed(appFailures.connection_lost);
    if ("byteLength" in bytes && bytes.byteLength !== size)
      return failed("The file changed while it was being read.");
    return asFile ? source.upload(name, bytes, signal, true) : source.upload(name, bytes, signal);
  });
}

const unreadable = "The file could not be read.";

async function upload(
  source: SessionSource,
  draft: Draft,
  file: File,
  chip: Extract<Chip, { state: "uploading" }>,
) {
  const {
    controller: { signal },
    file: info,
  } = chip;
  const outcome = await sendFile(source, { name: info.name, file, size: info.size }, signal);
  if (signal.aborted) return;
  if (!outcome.ok)
    return draft.finish(chip, { state: "failed", file: info, message: outcome.failure.message });
  draft.finish(chip, {
    state: "ready",
    file: info.note ? { ...outcome.value, note: info.note } : outcome.value,
  });
}

export function addFiles(
  source: SessionSource,
  draft: Draft,
  files: Iterable<File>,
  capabilities: AgentCapabilities,
  paste?: PastedText,
  note?: string,
  question = false,
) {
  const limits = question ? legacyAttachmentLimits : limitsFor(source);
  const errors: string[] = [];
  const existing = usableChips(draft.read().chips.filter((chip) => !paste || chip.paste !== paste));
  let remaining = limits.messageBytes - existing.reduce((sum, chip) => sum + chip.file.size, 0);
  const selected: { file: File; info: FileInfo }[] = [];
  const pictures: number[] = [];
  for (const file of files) {
    const info: FileInfo = {
      ...(note && { note }),
      name: file.name,
      size: file.size,
      kind: fileKind(file.type),
    };
    const picture = !question && info.kind === "image";
    const limit = picture
      ? maxFileBytes
      : info.kind === "image"
        ? limits.imageBytes
        : limits.fileBytes;
    let reason = refusal(info, capabilities, limit);
    if (!reason && existing.length + selected.length >= limits.count)
      reason = `A message takes at most ${limits.count} attachments.`;
    if (!reason && (picture ? 1 : info.size) + pictures.length > remaining)
      reason = `The limit for a message is ${sizeText(limits.messageBytes)}.`;
    if (!reason && note) {
      const others = draft.read().chips.filter((chip) => !paste || chip.paste !== paste);
      const { text, excerpts, command } = draft.read();
      reason =
        tooLong(
          text,
          withNotes(excerpts, [
            ...usableChips(others).map(({ file }) => ({ ...file, id: "" })),
            { name: file.name, id: "", note },
          ]),
          command,
        ) || null;
    }
    if (reason) {
      if (errors.length < maxMessageAttachments)
        errors.push(`${cut(file.name, maxAttachmentNameLength)}: ${reason}`);
      continue;
    }
    selected.push({ file, info });
    if (picture) pictures.push(file.size);
    else remaining -= file.size;
  }
  const budget = pictureBudget(pictures, remaining, limits.imageBytes);
  for (const { file, info } of selected) {
    if (info.kind === "image") info.size = Math.min(info.size, budget);
    const others = draft.read().chips.filter((chip) => !paste || chip.paste !== paste);
    const finished = begin("upload");
    if (!finished) return "Whaleshark will restart to finish updating.";
    const chip = {
      state: "uploading",
      file: info,
      ...(note && { picture: file }),
      controller: new AbortController(),
      paste,
    } as const;
    draft.update({ chips: [...others, chip], failure: null });
    void upload(source, draft, file, chip).finally(finished);
  }
  return errors.join(" ");
}
