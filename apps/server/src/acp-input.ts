import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import {
  commandNameSchema,
  modelIdSchema,
  imageMediaTypes,
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachments,
  maxMessageAttachmentBytes,
  maxMessageLength,
  maxPathLength,
  type AgentCommand,
} from "@whaleshark/protocol";
import type { AdapterAttachment } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { maxLineBytes, promptBytes } from "./acp-stream.ts";
import { acpTexts } from "./acp-texts.ts";
import { isObject } from "./acp-updates.ts";
import { readCommands } from "./agent-commands.ts";

export function checkedHooks(hooks: AcpHooks): AcpHooks {
  const { compactCommand, forget, steer, hiddenCommands = [] } = hooks;
  for (const flag of [
    hooks.models,
    hooks.inspectLevels,
    hooks.commands,
    hooks.contextUsage,
    hooks.files,
    hooks.images,
  ])
    if (flag !== undefined && typeof flag !== "boolean") throw new Error("Invalid ACP capability");
  if (
    hooks.defaults !== undefined &&
    (!modelIdSchema.safeParse(hooks.defaults?.model).success ||
      typeof hooks.defaults.level !== "function")
  )
    throw new Error("Invalid ACP defaults");
  if (compactCommand !== undefined && !commandNameSchema.safeParse(compactCommand).success)
    throw new Error("Invalid ACP compaction command");
  if (
    !Array.isArray(hiddenCommands) ||
    hiddenCommands.length > 64 ||
    [...hiddenCommands].some(
      (name) => !commandNameSchema.safeParse(name).success || Array.from(name).length > 64,
    )
  )
    throw new Error("Invalid hidden ACP commands");
  if (
    forget !== undefined &&
    (!Array.isArray(forget?.args) ||
      !forget.args.length ||
      forget.args.length > 4096 ||
      [...forget.args].some(
        (arg) => typeof arg !== "string" || arg.length > 4096 || arg.includes("\0"),
      ) ||
      Buffer.byteLength(JSON.stringify([...forget.args])) > 4096 ||
      typeof forget.accepts !== "function")
  )
    throw new Error("Invalid ACP removal arguments");
  if (
    steer !== undefined &&
    (typeof steer?.metadata !== "function" || typeof steer.receipt !== "function")
  )
    throw new Error("Invalid ACP steering hook");
  return {
    ...hooks,
    hiddenCommands: hiddenCommands.map((name) => name.toLowerCase()),
    ...(forget && { forget: { ...forget, args: [...forget.args] } }),
  };
}

function hidden(hooks: AcpHooks, name: string) {
  return (
    /^(?:plan|autopilot|mode|model)$/iu.test(name) ||
    hooks.hiddenCommands?.includes(name.toLowerCase())
  );
}

export function acpCommands(
  hooks: AcpHooks,
  value: unknown,
  drop: (reason: string) => void,
): AgentCommand[] | undefined {
  if (!Array.isArray(value)) return readCommands(value, drop);
  const mapped = [];
  for (const row of value as unknown[]) {
    if (!isObject(row) || (row.input != null && !isObject(row.input))) {
      mapped.push(null);
      continue;
    }
    if (typeof row.name === "string" && hidden(hooks, row.name)) continue;
    const hint = isObject(row.input) ? row.input.hint : null;
    mapped.push({
      name: row.name,
      description: row.description === "" ? null : (row.description ?? null),
      hint: hint === "" ? null : (hint ?? null),
    });
  }
  return readCommands(mapped, drop);
}

async function checkedData({ path, size, kind }: AdapterAttachment) {
  if ((await realpath(path)) !== path) throw new Error();
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== size) throw new Error();
    if (kind === "file") return "";
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error();
    return bytes.toString("base64", 0, size);
  } finally {
    await file.close();
  }
}

export async function acpInput(
  hooks: AcpHooks,
  image: boolean,
  sessionId: string,
  nextId: () => number,
  text: string,
  attachments: readonly AdapterAttachment[],
  metadata?: Record<string, unknown>,
) {
  const command = /^\s*\/(\S+)/u.exec(text)?.[1];
  if (command && hidden(hooks, command)) throw new Error(acpTexts.hidden(hooks.name));
  const invalid = new Error(acpTexts.attachment(hooks.name));
  if (
    attachments.length > maxMessageAttachments ||
    text.length > 2 * maxMessageLength ||
    Array.from(text).length > maxMessageLength
  )
    throw invalid;
  const prompt: ContentBlock[] = text ? [{ type: "text", text }] : [];
  const params = { sessionId, prompt, ...(metadata && { _meta: metadata }) };
  let total = 0;
  let encoded = 0;
  for (const { kind, path, name, size, mediaType } of attachments) {
    total += size;
    if (
      !isAbsolute(path) ||
      path.length > 2 * maxPathLength ||
      Array.from(path).length > maxPathLength ||
      !name ||
      name.length > 2 * maxAttachmentNameLength ||
      Array.from(name).length > maxAttachmentNameLength ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      total > maxMessageAttachmentBytes
    )
      throw invalid;
    if (kind === "file" && hooks.files && mediaType === null && size <= maxFileBytes) {
      prompt.push({ type: "resource_link", uri: pathToFileURL(path).href, name, size });
    } else if (
      kind === "image" &&
      mediaType &&
      imageMediaTypes.includes(mediaType) &&
      size <= maxImageBytes
    ) {
      if (!hooks.images || !image) throw new Error(acpTexts.noImage(hooks.name));
      encoded += 4 * Math.ceil(size / 3);
      prompt.push({ type: "image", mimeType: mediaType, data: "" });
    } else throw invalid;
  }
  if (promptBytes(nextId(), params) + encoded > maxLineBytes) throw new Error(acpTexts.tooLarge);
  try {
    for (const [index, attachment] of attachments.entries()) {
      const block = prompt[index + (text ? 1 : 0)];
      const data = await checkedData(attachment);
      if (block?.type === "image") block.data = data;
    }
  } catch {
    throw invalid;
  }
  if (promptBytes(nextId(), params) > maxLineBytes) throw new Error(acpTexts.tooLarge);
  return params;
}
