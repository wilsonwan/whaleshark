import {
  ProgressNotificationSchema,
  InitializeRequestSchema,
  InitializeResultSchema,
  ListToolsResultSchema,
  ListToolsRequestSchema,
  CallToolRequestSchema,
  InitializedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";

type Fields = Record<string, unknown>;
export type Id = number | string;
export type Message =
  | { kind: "request"; method: string; id: Id; progress?: Id }
  | { kind: "notification"; method: string; params?: Fields }
  | { kind: "response"; id: Id; result?: Fields };

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const name = /^[A-Za-z0-9_.-]{1,128}$/;
function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function isId(value: unknown): value is Id {
  return typeof value === "string" || Number.isSafeInteger(value);
}

function envelope(value: unknown): Message | undefined {
  if (!object(value) || value.jsonrpc !== "2.0") return;
  const { id, method, params, result, error } = value;
  if ("method" in value) {
    if (
      typeof method !== "string" ||
      !method ||
      "result" in value ||
      "error" in value ||
      (params !== undefined && !object(params))
    )
      return;
    if (method === "initialize" && !InitializeRequestSchema.safeParse(value).success) return;
    if (
      method === "notifications/initialized" &&
      !InitializedNotificationSchema.safeParse(value).success
    )
      return;
    if (method === "tools/list" && !ListToolsRequestSchema.safeParse(value).success) return;
    if (
      method === "tools/call" &&
      (!CallToolRequestSchema.safeParse(value).success || !name.test(String(params?.name)))
    )
      return;
    if (method === "notifications/progress" && !ProgressNotificationSchema.safeParse(value).success)
      return;
    if (method === "notifications/cancelled" && !isId(params?.requestId)) return;
    if (id === undefined) {
      if (
        method === "initialize" ||
        method === "tools/list" ||
        method === "tools/call" ||
        method === "ping"
      )
        return;
      return { kind: "notification", method, params };
    }
    if (!isId(id) || method.startsWith("notifications/")) return;
    const progress = object(params?._meta) ? params._meta.progressToken : undefined;
    if (progress !== undefined && !isId(progress)) return;
    return { kind: "request", id, method, progress };
  }
  if (
    !isId(id) ||
    "params" in value ||
    Object.hasOwn(value, "result") === Object.hasOwn(value, "error")
  )
    return;
  if (object(result)) return { kind: "response", id, result };
  if (object(error) && Number.isSafeInteger(error.code) && typeof error.message === "string")
    return { kind: "response", id };
  return;
}

export function validResult(method: string, result: Fields | undefined) {
  if (!result) return true;
  if (method === "initialize") return InitializeResultSchema.safeParse(result).success;
  if (method !== "tools/list") return true;
  const parsed = ListToolsResultSchema.safeParse(result);
  if (!parsed.success) return false;
  const names = new Set<string>();
  for (const tool of parsed.data.tools) {
    if (!name.test(tool.name) || names.has(tool.name)) return false;
    names.add(tool.name);
  }
  return true;
}

function exactInteger(token: string) {
  if (!Number.isSafeInteger(Number(token))) return false;
  const [mantissa, exponent = "0"] = token.split(/[eE]/u);
  const [whole, fraction = ""] = mantissa!.split(".");
  const digits = whole!.replace("-", "") + fraction;
  const places = fraction.length - Number(exponent);
  return places <= 0 || !/[1-9]/u.test(digits.slice(-places));
}

function isIdentifier(path: string[], field: string, message: Message) {
  if (path.length === 1) return field === "id";
  if (path[1] !== "params") return false;
  if (path.length === 2 && message.kind === "notification") {
    return (
      (field === "requestId" && message.method === "notifications/cancelled") ||
      (field === "progressToken" && message.method === "notifications/progress")
    );
  }
  return (
    path.length === 3 &&
    path[2] === "_meta" &&
    message.kind === "request" &&
    field === "progressToken"
  );
}

// JSON.parse keeps only the last occurrence of a key. Inspect the original tokens
// for duplicates, and keep numeric literals intact when removing whitespace.
export function decodeMessage(bytes: Buffer, privateText?: (text: string) => boolean) {
  try {
    const text = decoder.decode(bytes);
    const value: unknown = JSON.parse(text);
    const message = envelope(value);
    if (!message) return;
    const keys: Set<string>[] = [];
    const tokens = /"(?:[^"\\]|\\.)*"|[{}[\]]|true|false|null|[-+\d.eE]+|\s+/gu;
    let compact = "";
    let at = 0;
    let field = "";
    const path: string[] = [];
    for (const match of text.matchAll(tokens)) {
      const token = match[0];
      compact += text.slice(at, match.index);
      at = match.index + token.length;
      if (/^\s/u.test(token)) continue;
      compact += token;
      if (token === "{" || token === "[") {
        if (token === "{") keys.push(new Set());
        path.push(field);
      } else if (token === "}" || token === "]") {
        if (token === "}") keys.pop();
        path.pop();
      } else {
        const quoted = token.startsWith('"');
        const decoded = quoted ? (JSON.parse(token) as string) : token;
        if (privateText?.(decoded)) return;
        if (quoted) {
          let next = at;
          while (next < text.length && /\s/u.test(text[next]!)) next++;
          if (text[next] === ":") {
            const fields = keys.at(-1)!;
            if (fields.has(decoded)) return;
            fields.add(decoded);
            field = decoded;
            continue;
          }
        } else if (isIdentifier(path, field, message) && !exactInteger(token)) return;
      }
      field = "";
    }
    compact += text.slice(at);
    return { message, compact };
  } catch {
    return;
  }
}
