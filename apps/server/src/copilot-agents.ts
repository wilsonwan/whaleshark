import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import {
  errorCode,
  preferredContextTier,
  type CopilotAgents,
  type AgentModel,
} from "@whaleshark/protocol";
import { plainText } from "./clean-text.ts";
import { MethodError } from "./method-error.ts";

function repository(folder: string) {
  let root = folder;
  while (!existsSync(join(root, ".git"))) {
    const parent = dirname(root);
    if (parent === root) return folder;
    root = parent;
  }
  return root;
}

function regularDirectory(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
}

function metadata(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 256 * 1024) return;
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/u, "");
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text)?.[1] ?? "";
  function field(key: string, max: number) {
    const line = header.split(/\r?\n/u).find((s) => s.startsWith(key + ":"));
    const value = line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/u, "$2");
    return value ? plainText.line(value, max) || null : null;
  }
  return {
    name: field("name", 128),
    description: field("description", 512),
    selectable: field("user-invocable", 16)?.toLowerCase() !== "false",
  };
}

export function discoverCopilot(
  home: string,
  project: string,
  folder: string,
  trusted: boolean,
  saved?: { id: string; previousFolders: string[] },
) {
  const rows: (CopilotAgents["agents"][number] & { slug: string; file: string })[] = [];
  function identity(path: string, source: string, file: string) {
    return createHash("sha256")
      .update(JSON.stringify([project, path, source, file]))
      .digest("hex");
  }
  let message = trusted
    ? undefined
    : "Repository agents are unavailable until you trust this folder.";
  function list(source: "user" | "project", root: string, sub: string) {
    try {
      const parent = join(root, sub);
      const directory = join(parent, "agents");
      if (!regularDirectory(parent) || !regularDirectory(directory)) return;
      let count = 0;
      for (const file of readdirSync(directory).sort()) {
        if (!file.endsWith(".md") || file.startsWith(".")) continue;
        if (count >= 100) break;
        const slug = file.replace(/(?:\.agent)?\.md$/u, "");
        const id = saved?.previousFolders.some((path) => identity(path, source, file) === saved.id)
          ? saved.id
          : identity(folder, source, file);
        const row: (typeof rows)[number] = {
          id,
          slug,
          file,
          source,
          name: plainText.line(slug, 128) || "Unnamed agent",
          description: null,
        };
        try {
          const info = metadata(join(directory, file));
          if (!info) row.unavailableReason = "Choose a regular agent file up to 256 KB.";
          else {
            row.name = info.name ?? row.name;
            row.description = info.description;
            if (!info.selectable)
              row.unavailableReason = "This agent does not allow direct selection.";
            if (!/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,127}$/u.test(slug))
              row.unavailableReason = "This file name cannot be used to select an agent.";
          }
        } catch {
          row.unavailableReason = "The agent file could not be read.";
        }
        rows.push(row);
        count++;
      }
    } catch {
      message = "Some agent folders could not be read.";
    }
  }
  list("user", home, ".copilot");
  if (trusted) list("project", repository(folder), ".github");
  for (const row of rows)
    if (rows.some((other) => other !== row && other.slug.toLowerCase() === row.slug.toLowerCase()))
      row.unavailableReason = "More than one agent uses this file name. Rename one to choose it.";
  return {
    agents: rows.map(({ slug: _slug, file: _file, ...row }) => row),
    forWorktree(id: string, path: string) {
      const row = rows.find((item) => item.id === id && !item.unavailableReason);
      if (!row)
        throw new MethodError(
          errorCode.invalidParams,
          "This Copilot agent is unavailable in this folder.",
        );
      const local = identity(path, row.source, row.file);
      discoverCopilot(home, project, path, trusted).resolve(local);
      return local;
    },
    ...(message && { message }),
    resolve(id: string) {
      const row = rows.find((r) => r.id === id);
      if (!row || row.unavailableReason)
        throw new MethodError(
          errorCode.invalidParams,
          row?.unavailableReason ?? message ?? "This Copilot agent is unavailable in this folder.",
        );
      return row.slug;
    },
  };
}

export function checkedTier(model: AgentModel | undefined, tier: string | null | undefined) {
  if (tier == null)
    return model && new Set(model.contextTiers?.map((t) => t.tokens)).size > 1
      ? preferredContextTier(model)?.id
      : undefined;
  if (!model?.contextTiers?.some((t) => t.id === tier))
    throw new MethodError(
      errorCode.modelUnavailable,
      "That context window is unavailable for this model.",
    );
  return tier;
}
