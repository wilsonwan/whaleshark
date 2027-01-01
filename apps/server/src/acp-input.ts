import { isDeepStrictEqual } from "node:util";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import {
  commandNameSchema,
  modelIdSchema,
  audioMediaTypes,
  imageMediaTypes,
  maxAudioBytes,
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxCommands,
  maxMessageAttachments,
  maxMessageAttachmentBytes,
  maxPathLength,
  type AgentCommand,
} from "@whaleshark/protocol";
import type { AdapterAttachment, RestartContext } from "./adapter.ts";
import { fitsMessage } from "./handover.ts";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { maxLineBytes, promptBytes } from "./acp-stream.ts";
import { sensitive } from "./acp-forms.ts";
import { acpTexts } from "./acp-texts.ts";
import { isObject } from "./acp-updates.ts";
import { readCommands, repeatedCommandReason, cutCommandsReason } from "./agent-commands.ts";

export function fixedJson<T>(value: T): T {
  const encoded = JSON.stringify(value);
  if (
    Buffer.byteLength(encoded) > 4096 ||
    sensitive(encoded) ||
    /authorization|bearer\s|(?<![a-z0-9_-])[a-z0-9_-]{43}(?![a-z0-9_-])/iu.test(encoded)
  )
    throw new Error("Invalid fixed ACP settings");
  const copy = JSON.parse(encoded) as T;
  if (!isDeepStrictEqual(copy, value)) throw new Error("Invalid fixed ACP settings");
  return copy;
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}
export function checkedArguments(args: readonly string[]): string[] {
  if (!isArray(args) || args.some((arg: unknown) => typeof arg !== "string" || arg.includes("\0")))
    throw new Error("Invalid ACP arguments");
  return [...fixedJson(args)];
}

export function checkedHooks(hooks: AcpHooks): AcpHooks {
  if (hooks.authMeta !== undefined) {
    const authMeta = fixedJson(hooks.authMeta);
    if (
      !readId(hooks.authMethod) ||
      !isObject(authMeta) ||
      Buffer.byteLength(JSON.stringify(authMeta)) > 1024
    )
      throw new Error("Invalid ACP authentication metadata");
    hooks = { ...hooks, authMeta };
  }
  const { compactCommand, forget, steer, hiddenCommands = [] } = hooks;
  for (const flag of [
    hooks.tools,
    hooks.uniqueServerName,
    hooks.listToolsOnce,
    hooks.relayedServers,
    hooks.models,
    hooks.sessionModelDefaults,
    hooks.inspectLevels,
    hooks.commands,
    hooks.contextUsage,
    hooks.files,
    hooks.images,
  ])
    if (flag !== undefined && typeof flag !== "boolean") throw new Error("Invalid ACP capability");
  for (const hook of [hooks.mcpTool, hooks.serverAvailable, hooks.reopenMode])
    if (hook !== undefined && typeof hook !== "function") throw new Error("Invalid ACP tool hook");
  if (
    hooks.defaults !== undefined &&
    (!modelIdSchema.safeParse(hooks.defaults?.model).success ||
      typeof hooks.defaults.level !== "function")
  )
    throw new Error("Invalid ACP defaults");
  const field = (value: unknown) =>
    typeof value === "string" && !!readId(value) && !/[\s\p{Cc}]/u.test(value);
  const { commandField, omitInputFields } = hooks;
  if (
    (commandField !== undefined && !field(commandField)) ||
    (omitInputFields !== undefined &&
      (!isArray(omitInputFields) ||
        omitInputFields.length > 64 ||
        [...omitInputFields].some((name) => !field(name))))
  )
    throw new Error("Invalid ACP tool fields");
  if (compactCommand !== undefined && !commandNameSchema.safeParse(compactCommand).success)
    throw new Error("Invalid ACP compaction command");
  if (
    !isArray(hiddenCommands) ||
    hiddenCommands.length > 64 ||
    [...hiddenCommands].some(
      (name) =>
        !commandNameSchema.safeParse(name).success ||
        name.includes("/") ||
        Array.from(name).length > 64,
    )
  )
    throw new Error("Invalid hidden ACP commands");
  if (forget !== undefined) {
    const invalid = new Error("Invalid ACP removal arguments");
    if (!Array.isArray(forget?.args) || !forget.args.length || typeof forget.accepts !== "function")
      throw invalid;
    let bytes = 1;
    for (const arg of forget.args) {
      if (typeof arg !== "string" || arg.includes("\0")) throw invalid;
      bytes += Buffer.byteLength(JSON.stringify(arg)) + 1;
      if (bytes > 4096) throw invalid;
    }
  }
  if (
    steer !== undefined &&
    (typeof steer?.metadata !== "function" || typeof steer.receipt !== "function")
  )
    throw new Error("Invalid ACP steering hook");
  return {
    ...hooks,
    ...(omitInputFields && { omitInputFields: [...omitInputFields] }),
    ...(hooks.toolArgs !== undefined && { toolArgs: checkedArguments(hooks.toolArgs) }),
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
  const kept = new Map<string, AgentCommand>();
  let cut = false;
  const batch: unknown[] = [];
  function flush() {
    for (const command of readCommands(batch, drop) ?? []) {
      if (hidden(hooks, command.name)) continue;
      if (kept.size === maxCommands) {
        if (!cut) drop(cutCommandsReason);
        cut = true;
      } else if (kept.has(command.name)) drop(repeatedCommandReason);
      else kept.set(command.name, command);
    }
    batch.length = 0;
  }
  for (const row of value as unknown[]) {
    if (!isObject(row) || (row.input != null && !isObject(row.input))) batch.push(null);
    else {
      const hint = isObject(row.input) ? row.input.hint : null;
      batch.push({
        name: row.name,
        ...(hooks.custom &&
          (row.skill === true ||
            row.type === "skill" ||
            row.kind === "skill" ||
            (isObject(row._meta) && row._meta.skill === true)) && {
            skill: true,
          }),
        description: row.description === "" ? null : (row.description ?? null),
        hint: hint === "" ? null : (hint ?? null),
      });
    }
    if (batch.length === maxCommands) flush();
  }
  if (batch.length) flush();
  return [...kept.values()];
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

function tooLong(text: string, limit: number) {
  for (const _point of text) if (--limit < 0) return true;
  return false;
}

export async function acpInput(
  hooks: AcpHooks,
  prompt: { image: boolean; audio?: boolean },
  sessionId: string,
  nextId: () => number,
  text: string,
  attachments: readonly AdapterAttachment[],
  metadata?: Record<string, unknown>,
  restartContext?: RestartContext,
) {
  const command = /^\s*\/(\S+)/u.exec(text)?.[1];
  if (command && hidden(hooks, command)) throw new Error(acpTexts.hidden(hooks.name));
  const invalid = new Error(acpTexts.attachment(hooks.name));
  if (attachments.length > maxMessageAttachments || !fitsMessage(text, restartContext))
    throw invalid;
  const blocks: ContentBlock[] = text ? [{ type: "text", text }] : [];
  const params = { sessionId, prompt: blocks, ...(metadata && { _meta: metadata }) };
  let total = 0;
  let encoded = 0;
  for (const { kind, path, name, size, mediaType } of attachments) {
    total += size;
    if (
      !isAbsolute(path) ||
      tooLong(path, maxPathLength) ||
      !name ||
      tooLong(name, maxAttachmentNameLength) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      total > maxMessageAttachmentBytes
    )
      throw invalid;
    if (kind === "file" && hooks.files && mediaType === null && size <= maxFileBytes) {
      blocks.push({ type: "resource_link", uri: pathToFileURL(path).href, name, size });
    } else if (kind === "image" && size <= maxImageBytes) {
      const mimeType = imageMediaTypes.find((allowed) => allowed === mediaType);
      if (!mimeType) throw invalid;
      if (!hooks.images || !prompt.image) throw new Error(acpTexts.noImage(hooks.name));
      encoded += 4 * Math.ceil(size / 3);
      blocks.push({ type: "image", mimeType, data: "" });
    } else if (kind === "audio" && size <= maxAudioBytes) {
      const mimeType = audioMediaTypes.find((allowed) => allowed === mediaType);
      if (!mimeType) throw invalid;
      if (!prompt.audio) throw new Error(acpTexts.noAudio(hooks.name));
      encoded += 4 * Math.ceil(size / 3);
      blocks.push({ type: "audio", mimeType, data: "" });
    } else throw invalid;
  }
  if (promptBytes(nextId(), params) + encoded > maxLineBytes) throw new Error(acpTexts.tooLarge);
  try {
    for (const [index, attachment] of attachments.entries()) {
      const block = blocks[index + (text ? 1 : 0)];
      const data = await checkedData(attachment);
      if (block?.type === "image" || block?.type === "audio") block.data = data;
    }
  } catch {
    throw invalid;
  }
  if (promptBytes(nextId(), params) > maxLineBytes) throw new Error(acpTexts.tooLarge);
  return params;
}
