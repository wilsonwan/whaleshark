import {
  mcpInputSchema,
  networkPathError,
  type McpDefinition,
  type McpServer,
} from "@whaleshark/protocol";
import { definition, fits, save } from "./definition";

export interface Field {
  name: string;
  value: string | null;
}
export interface Draft {
  name: string;
  enabled: boolean;
  kind: "command" | "http";
  address: string;
  args: string[];
  fields: Field[];
  startWithSession?: boolean;
  oauth: boolean;
  clientId: string;
}

export function draft(server?: McpServer): Draft {
  return definitionDraft(server && definition(server));
}

export function definitionDraft(server?: McpDefinition): Draft {
  const t = server?.transport;
  const http = t?.kind === "http";
  return {
    name: server?.name ?? "",
    enabled: server?.enabled ?? false,
    kind: t?.kind ?? "command",
    address: (http ? t.url : t?.command) ?? "",
    args: !http && t ? t.args : [],
    startWithSession: t?.kind === "command" ? t.startWithSession : undefined,
    fields: t
      ? [
          ...Object.entries(http ? t.headers : t.env).map(([name, value]) => ({ name, value })),
          ...(http ? t.secretHeaders : t.secretEnv).map((name) => ({ name, value: null })),
        ]
      : [],
    oauth: http && t.auth === "oauth",
    clientId: http ? (t.clientId ?? "") : "",
  };
}

export function check(d: Draft, old?: McpServer) {
  const errors: Record<string, string> = {};
  const http = d.kind === "http";
  const plain: [string, string][] = [];
  const secrets: string[] = [];
  const keys = new Map<string, number>();
  d.fields.forEach(({ name, value }, i) => {
    const key = http ? name.toLowerCase() : name;
    const valid = http ? /^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,128}$/ : /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
    if (!valid.test(name))
      errors["key" + i] = http
        ? "Use an HTTP token of 1 to 128 characters."
        : "Use up to 128 letters, digits or underscores, starting with a letter or underscore.";
    else if (keys.has(key)) {
      const message = "Choose a unique name across plain and secret fields.";
      errors["key" + keys.get(key)!] = message;
      errors["key" + i] = message;
    } else if (http && key === "authorization" && (value !== null || d.oauth))
      errors["key" + i] = "Authorization must be secret and cannot be used with OAuth.";
    keys.set(key, i);
    if (value === null) secrets.push(name);
    else {
      if (
        Array.from(value).length > 4096 ||
        /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value.replaceAll("\t", ""))
      )
        errors["value" + i] =
          "Use up to 4,096 characters without line breaks or controls except tabs.";
      plain.push([name, value]);
    }
  });
  if (plain.length > (http ? 32 : 64) || secrets.length > (http ? 16 : 32))
    errors.fields = http
      ? "Use at most 32 plain headers and 16 secret headers."
      : "Use at most 64 plain variables and 32 secret variables.";
  const pairs = Object.keys(errors).length ? {} : Object.fromEntries(plain);
  const result = mcpInputSchema.safeParse({
    name: d.name,
    enabled: d.enabled,
    transport: http
      ? {
          kind: "http",
          url: d.address,
          headers: pairs,
          secretHeaders: secrets,
          auth: d.oauth ? "oauth" : "none",
          ...(d.oauth && d.clientId && { clientId: d.clientId }),
        }
      : {
          kind: "command",
          command: d.address,
          args: d.args,
          env: pairs,
          secretEnv: secrets,
          ...(d.startWithSession !== undefined && { startWithSession: d.startWithSession }),
        },
  });
  if (!result.success) {
    for (const { path, message } of result.error.issues) {
      if (path[0] === "name")
        errors.name =
          "Use 1 to 32 lower-case letters, digits, underscores or hyphens, starting with a letter. whaleshark is reserved.";
      else if (path[1] === "args") {
        if (path[2] === undefined) errors.args = "Use at most 64 arguments.";
        else errors["arg" + String(path[2])] = "Use 1 to 4,096 characters without controls.";
      } else if (path[1] === "clientId")
        errors.clientId = "Use up to 1,024 UTF-8 bytes without controls.";
      else if (path[1] === "env" || path[1] === "headers")
        errors.fields = "Check field names and values.";
      else if (message === networkPathError) errors.address = message;
      else
        errors.address = http
          ? "Use HTTPS or loopback HTTP without user information, up to 2,048 characters before and after normalisation."
          : "Use an absolute path or bare program name of 1 to 1,024 characters.";
    }
    return { errors };
  }
  if (Object.keys(errors).length) return { errors };
  const next = result.data;
  if (!fits(next, old))
    errors.size = "Reduce the stored server definition to 64 KiB including its id and times.";
  const action = save(next, old);
  if (!action) errors.change = "Change at least one field before reviewing.";
  return { errors, review: action && !Object.keys(errors).length ? { action, next } : undefined };
}
