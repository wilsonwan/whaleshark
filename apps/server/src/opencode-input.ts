import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import {
  imageMediaTypes,
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachments,
  maxMessageAttachmentBytes,
  maxCommandDescriptionLength,
  maxCommandHintLength,
  type AgentCommand,
} from "@whaleshark/protocol";
import { fitsPrompt } from "./handover.ts";
import type { AdapterAttachment } from "./adapter.ts";
import { kindOf } from "./attachments/kinds.ts";
import { readCommands } from "./agent-commands.ts";
import type { TextCleaner } from "./clean-text.ts";
import { jsonBytes } from "./item-size.ts";
import { fields, maxEventBytes, OpenCodeError } from "./opencode-http.ts";

function optional(value: unknown, limit: number, clean: TextCleaner) {
  return typeof value === "string" && value ? clean.line(value, limit) : null;
}

export function openCodeCommands(
  reply: unknown,
  clean: TextCleaner,
  drop: (reason: string) => void,
) {
  const rows: unknown = fields(reply) ? reply.data : undefined;
  if (!Array.isArray(rows)) return readCommands(rows, drop);
  const commands = readCommands(
    (rows as unknown[]).map((row) =>
      fields(row)
        ? {
            name: row.name,
            description: optional(row.description, maxCommandDescriptionLength, clean),
            hint: optional(row.hint, maxCommandHintLength, clean),
          }
        : null,
    ),
    drop,
  );
  return rows.length && !commands?.length ? undefined : commands;
}

export function commandFor(text: string, commands?: AgentCommand[]) {
  const match = /^\/([^\s]+)(?:\s+|$)/u.exec(text);
  if (match && commands?.some((command) => command.name === match[1]))
    return { name: match[1], text: text.slice(match[0].length) };
}

const unreadable = "OpenCode could not read a message attachment.";
const tooLarge = "These images are too large to send together. Try fewer or smaller images.";

function checkFile({ path, kind, size, mediaType }: AdapterAttachment) {
  let file: number | undefined;
  try {
    if (realpathSync.native(path) !== path) throw new Error();
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(file);
    if (!info.isFile() || info.size !== size) throw new Error();
    if (kind === "file") return "";
    const buffer = Buffer.alloc(size + 1);
    let used = 0;
    while (used < buffer.length) {
      const read = readSync(file, buffer, used, buffer.length - used, null);
      if (!read) break;
      used += read;
    }
    if (used !== size || kindOf(buffer.subarray(0, used)).mediaType !== mediaType)
      throw new Error();
    return buffer.toString("base64", 0, used);
  } catch {
    throw new OpenCodeError(unreadable);
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

export function openCodeInput(
  id: string,
  text: string,
  attachments: readonly AdapterAttachment[],
  command?: { name: string; text: string },
  steer = false,
) {
  if (
    (!text && !attachments.length) ||
    !fitsPrompt(text, steer) ||
    attachments.length > maxMessageAttachments
  )
    throw new OpenCodeError(unreadable);
  let total = 0;
  let encoded = 0;
  const files = attachments.map(({ kind, path, size, mediaType, name }) => {
    total += size;
    if (
      !isAbsolute(path) ||
      path.length > 65536 ||
      !name ||
      /[/\p{Cc}]/u.test(name) ||
      Array.from(name).length > maxAttachmentNameLength ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      total > maxMessageAttachmentBytes
    )
      throw new OpenCodeError(unreadable);
    if (kind === "file" && size <= maxFileBytes && mediaType === null)
      return { name, uri: pathToFileURL(path).href };
    if (
      kind !== "image" ||
      !mediaType ||
      !imageMediaTypes.some((type) => type === mediaType) ||
      size > maxImageBytes
    )
      throw new OpenCodeError(unreadable);
    encoded += 4 * Math.ceil(size / 3);
    return { name, uri: `data:${mediaType};base64,` };
  });
  const body = {
    ...(command ?? { id, text }),
    ...(files.length ? { files } : {}),
    ...(steer ? { delivery: "steer", resume: false } : {}),
  };
  if (jsonBytes(body) + encoded > maxEventBytes) throw new OpenCodeError(tooLarge);
  for (const [index, attachment] of attachments.entries())
    files[index]!.uri += checkFile(attachment);
  return body;
}
