import type { PastedText } from "./paste";
import { begin } from "../update/current";
import {
  maxAttachmentNameLength,
  maxDataBytes,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
} from "@whaleshark/protocol";
import { type AgentCapabilities, type SessionSource, appFailures } from "../sessions";
import { cut } from "../ui/cut";
import { machineOf, usableChips, type Chip, type Draft, type FileInfo } from "./drafts";

export function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const mib = bytes >= 1024 * 1024;
  const value = bytes / (mib ? 1024 * 1024 : 1024);
  return `${value.toLocaleString("en-GB", { maximumFractionDigits: 1 })} ${mib ? "MiB" : "KiB"}`;
}

export function attachmentLimit(all: readonly Chip[], adding?: number) {
  const chips = usableChips(all);
  if (chips.length + (adding === undefined ? 0 : 1) > maxMessageAttachments)
    return `A message takes at most ${maxMessageAttachments} attachments.`;
  if (chips.reduce((sum, chip) => sum + chip.file.size, adding ?? 0) > maxMessageAttachmentBytes)
    return `The limit for a message is ${sizeText(maxMessageAttachmentBytes)}.`;
  return undefined;
}

export function blockedBy(all: readonly Chip[], chosen?: AgentCapabilities) {
  const chips = usableChips(all);
  if (all.some((chip) => chip.state === "gone" && chip.paste))
    return "Try uploading the pasted text again or remove it.";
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
  return attachmentLimit(chips);
}

export function fileKind(type: string) {
  return type.startsWith("image/") ? "image" : "file";
}

function refusal(all: readonly Chip[], file: FileInfo, capabilities: AgentCapabilities) {
  const problem = attachmentLimit(all, file.size);
  if (problem) return problem;
  if (Array.from(file.name).length > maxAttachmentNameLength)
    return `A name can have at most ${maxAttachmentNameLength} characters.`;
  const image = file.kind === "image";
  const limit = image ? maxImageBytes : maxFileBytes;
  if (file.size > limit)
    return `The limit for ${image ? "an image" : "a file"} is ${sizeText(limit)}.`;
  if (image ? !capabilities.images : !capabilities.files)
    return `The agent does not take ${image ? "images" : "files"}.`;
  return null;
}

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
  const machine = machineOf(source.getConnection());
  const fail = (message: string) => draft.finish(chip, { state: "failed", file: info, message });
  let bytes: Uint8Array | File;
  try {
    bytes = file.size > maxDataBytes ? file : new Uint8Array(await file.arrayBuffer());
  } catch {
    fail("The file could not be read. Attach it again.");
    return;
  }
  if (signal.aborted) return;
  if (machineOf(source.getConnection()) !== machine) return fail(appFailures.connection_lost);
  if ("byteLength" in bytes && bytes.byteLength !== info.size)
    return fail("The file changed while it was being read.");
  const outcome = await source.upload(info.name, bytes, signal);
  if (!outcome.ok) return fail(outcome.failure.message);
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
) {
  if (!capabilities.images && !capabilities.files) return "The agent does not take attachments.";
  const errors: string[] = [];
  for (const file of files) {
    const info: FileInfo = {
      ...(note && { note }),
      name: file.name,
      size: file.size,
      kind: fileKind(file.type),
    };
    const others = draft.read().chips.filter((chip) => !paste || chip.paste !== paste);
    const reason = refusal(others, info, capabilities);
    if (reason) {
      if (errors.length < maxMessageAttachments)
        errors.push(`${cut(file.name, maxAttachmentNameLength)}: ${reason}`);
      continue;
    }
    const finished = begin("upload");
    if (!finished) return "Whaleshark will restart to finish updating.";
    const chip = {
      state: "uploading",
      file: info,
      controller: new AbortController(),
      paste,
    } as const;
    draft.update({ chips: [...others, chip], failure: null });
    void upload(source, draft, file, chip).finally(finished);
  }
  return errors.join(" ");
}
