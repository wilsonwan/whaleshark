import type { ToolCallStatus } from "@agentclientprotocol/sdk";

/**
 * Follows the library's validators for stable ACP, which its package does not export: a wrong
 * required field refuses the update, and a wrong optional one counts as absent.
 */

export type Fields = Readonly<Record<string, unknown>>;

const statuses = new Set<unknown>(["pending", "in_progress", "completed", "failed"]);

const kinds = new Set<unknown>([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);

export function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const textOrAbsent = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The text that stands for a content block, or undefined when its schema refuses it. */
export function blockText(block: Fields): string | undefined {
  const isMedia = typeof block.data === "string" && typeof block.mimeType === "string";
  switch (block.type) {
    case "text":
      return textOrAbsent(block.text);
    case "image":
      return isMedia ? "[image]" : undefined;
    case "audio":
      return isMedia ? "[audio]" : undefined;
    case "resource_link":
      return typeof block.name === "string" ? textOrAbsent(block.uri) : undefined;
    case "resource": {
      const { resource } = block;
      if (!isObject(resource)) return undefined;
      const hasBody = typeof resource.text === "string" || typeof resource.blob === "string";
      return hasBody ? textOrAbsent(resource.uri) : undefined;
    }
    default:
      return undefined;
  }
}

/** An absent field leaves the tool call's own as it was. */
export interface ToolCallFields {
  id: string;
  meta: Fields;
  title?: string;
  name?: string;
  kind?: string;
  status?: ToolCallStatus;
  content?: readonly unknown[];
  path?: string | null;
  rawInput?: unknown;
  rawOutput?: unknown;
}

export function readToolCall(update: Fields): ToolCallFields | undefined {
  const { toolCallId: id, title, locations, content, status, kind } = update;
  if (typeof id !== "string") return undefined;
  if (update.sessionUpdate === "tool_call" && typeof title !== "string") return undefined;
  const meta: Record<string, unknown> = {};
  const details = isObject(update._meta) ? update._meta : {};
  for (const key of ["secret", "sensitive", "writeOnly"]) {
    if (update[key] === true || details[key] === true) meta[key] = true;
  }
  for (const key of ["kind", "type"]) {
    const value = details[key] ?? (key === "kind" && !kinds.has(kind) ? kind : undefined);
    if (typeof value === "string") meta[key] = value.length <= 256 ? value : "(unknown)";
  }
  const fields: ToolCallFields = {
    id,
    meta,
    rawInput: update.rawInput,
    rawOutput: update.rawOutput,
  };
  if (typeof title === "string") fields.title = title;
  if (typeof update.name === "string") fields.name = update.name;
  if (kinds.has(kind)) fields.kind = kind as string;
  if (statuses.has(status)) fields.status = status as ToolCallStatus;
  if (Array.isArray(content)) fields.content = content;
  if (Array.isArray(locations)) {
    const first: unknown = locations.find((one) => isObject(one) && typeof one.path === "string");
    fields.path = isObject(first) ? (first.path as string) : null;
  }
  return fields;
}

export function readNotice(update: Fields): string | undefined {
  const { severity, title, description } = update;
  if (typeof severity !== "string" || typeof title !== "string" || title === "") return undefined;
  return typeof description === "string" && description !== "" ? `${title}\n${description}` : title;
}
