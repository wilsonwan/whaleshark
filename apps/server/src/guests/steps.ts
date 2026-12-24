import { posix } from "node:path";
import type { ItemContent, Tool, ToolStatus } from "@whaleshark/protocol";
import { visibleLine } from "../hub/notice.ts";
import type { CopyItem } from "./program/wire.ts";

const maxName = 160;

/** Names of files that often hold secrets, or that say something of the person's accounts. */
const secretName =
  /^\.env|\.env$|secret|credential|passw|passphrase|api[-_]?key|(?:^|[._-])tokens?(?:\.(?:json|txt|ya?ml|toml))?$|(?:^|[._-])(?:id_(?:rsa|dsa|ecdsa|ed25519)|auth\.json|htpasswd|netrc|npmrc|pypirc|pgpass|kubeconfig|git-credentials|vault|keystore|keychain)|\.(?:pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|ovpn|cer|crt)$/i;
const secretFolders = /^\.(?:ssh|aws|gnupg|kube|docker|azure|config)$/i;

/** A path that a shell or another system reads as one from elsewhere. */
const fromElsewhere = /^(?:[~$%]|[\w+.-]+:)|\\/;

/** The path inside the project, or undefined when a guest may not see it. */
export function shownPath(path: string, folders: readonly string[]): string | undefined {
  if (fromElsewhere.test(path)) return undefined;
  const inside = posix.isAbsolute(path)
    ? folders
        .map((folder) => posix.relative(folder, path))
        .find((each) => each && !each.startsWith("..") && !posix.isAbsolute(each))
    : posix.normalize(path);
  if (!inside || inside === "." || inside.startsWith("..")) return undefined;
  const parts = inside.split("/");
  if (parts.some((part) => secretName.test(part) || secretFolders.test(part))) return undefined;
  const line = visibleLine(inside, maxName);
  return line === inside ? line : undefined;
}

const words: Readonly<Record<Tool["kind"] | "subagent", [done: string, live: string]>> = {
  command: ["Ran a command", "Running a command"],
  edit: ["Edited", "Editing"],
  read: ["Read", "Reading"],
  search: ["Searched the project", "Searching the project"],
  fetch: ["Read a web page", "Reading a web page"],
  other: ["Used a tool", "Using a tool"],
  subagent: ["Ran a subagent", "Running a subagent"],
};

const states: Readonly<Record<ToolStatus, Pick<CopyItem, "state"> & { after: string }>> = {
  running: { state: "live", after: "" },
  done: { state: "done", after: "" },
  failed: { state: "failed", after: " and it failed" },
  declined: { state: "done", after: ", which was not allowed" },
  cancelled: { state: "done", after: ", which was stopped" },
};

function files(tool: Extract<Tool, { kind: "edit" | "read" }>, folders: readonly string[]) {
  if (tool.kind === "read") return shownPath(tool.path, folders) ?? "a file";
  const paths = new Set(tool.changes.map(({ path }) => path));
  const count = paths.size + tool.changesOmitted;
  if (count > 1) return `${count.toLocaleString("en-GB")} files`;
  const [only = ""] = paths;
  return shownPath(only, folders) ?? "a file";
}

export type Shown = Pick<CopyItem, "kind" | "text" | "state">;

/** One line in fixed words. Only the name of a file inside the project is ever added. */
export function toolStep(
  { tool, status }: Extract<ItemContent, { kind: "tool" }>,
  folders: readonly string[],
): Shown {
  const { state, after } = states[status];
  const [done, live] = words[tool.kind];
  const said = state === "live" ? live : done;
  const named = tool.kind === "edit" || tool.kind === "read";
  return { kind: "step", state, text: (named ? `${said} ${files(tool, folders)}` : said) + after };
}

export function subagentStep({ status }: Extract<ItemContent, { kind: "subagent" }>): Shown {
  const { state, after } = states[status === "stopped" ? "cancelled" : status];
  return { kind: "step", state, text: words.subagent[state === "live" ? 1 : 0] + after };
}
