import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

/**
 * What the agents this server knows read by themselves in a folder where they start, in lower case.
 * Some read the files of others too, so each name counts for every agent. Taken from Claude Code,
 * Codex 0.180, OpenCode, Copilot CLI, Grok, Antigravity and Pi as of December 2026.
 */
const readByAgents = new Set([
  "_agent",
  "_agents",
  ".agent",
  ".agents",
  ".antigravity",
  ".claude",
  ".clinerules",
  ".codex",
  ".copilot",
  ".cursor",
  ".cursorrules",
  ".gemini",
  ".grok",
  ".mcp.json",
  ".opencode",
  ".pi",
  ".windsurf",
  ".windsurfrules",
  "mcp.json",
  "opencode.json",
  "opencode.jsonc",
]);
const instructions =
  /^(?:agents?|claude|codex|context|copilot|gemini|grok)(?:[.-](?:local|override|instructions))?\.md$/;

/** The same for folders that also hold things no agent reads by itself. */
const readInside: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    ".github",
    new Set([
      "agents",
      "copilot",
      "copilot-instructions.md",
      "extensions",
      "hooks",
      "instructions",
      "lsp.json",
      "mcp.json",
      "prompts",
      "skills",
    ]),
  ],
  [".vscode", new Set(["mcp.json"])],
]);

const isRead = (name: string) => readByAgents.has(name) || instructions.test(name);

const lowerNames = async (folder: string) =>
  new Set((await readdir(folder)).map((name) => name.toLowerCase()));

async function holdsHere(folder: string) {
  const entries = await readdir(folder, { withFileTypes: true });
  let isTop = false;
  let isLinked = false;
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (isRead(name)) return { holds: true, isTop, isLinked };
    // A linked worktree and a submodule have a file there, and may lie in another repository.
    if (name === ".git") {
      isTop = entry.isDirectory();
      isLinked = !isTop;
    }
    const inside = readInside.get(name);
    if (inside && entry.isSymbolicLink()) return { holds: true, isTop, isLinked };
    if (inside && entry.isDirectory())
      for (const inner of await lowerNames(join(folder, entry.name)))
        if (inside.has(inner)) return { holds: true, isTop, isLinked };
  }
  return { holds: false, isTop, isLinked };
}

/** The main checkout of the linked worktree at the folder, or undefined for a submodule. */
async function mainCheckout(folder: string) {
  const [, path] = /^gitdir: (.+)$/m.exec(await readFile(join(folder, ".git"), "utf8")) ?? [];
  if (path === undefined) return undefined;
  const list = dirname(resolve(folder, path));
  const git = dirname(list);
  return basename(list) === "worktrees" && basename(git) === ".git" ? dirname(git) : undefined;
}

/**
 * Whether Codex finds hooks for these folders of a linked worktree in the main checkout, where it
 * looks for them too.
 */
async function codexInMainCheckout(worktree: string, folders: readonly string[]) {
  const main = await mainCheckout(worktree);
  if (main === undefined) return false;
  for (const folder of folders) {
    const there = join(main, relative(worktree, folder));
    const names = await lowerNames(there).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set<string>();
      throw error;
    });
    if (names.has(".codex")) return true;
  }
  return false;
}

/**
 * Whether an agent that starts in the folder reads something there by itself, or in the folders
 * above it up to the top of the repository. Without a repository that is up to the `home` folder,
 * whose own files belong to the person. True when it cannot tell.
 */
export async function holdsSomethingToTrust(folder: string, home: string): Promise<boolean> {
  try {
    const personal = await realpath(home).catch(() => home);
    const passed: string[] = [];
    for (let at = await realpath(folder); ; at = dirname(at)) {
      passed.push(at);
      const { holds, isTop, isLinked } = await holdsHere(at);
      if (holds || (isLinked && (await codexInMainCheckout(at, passed)))) return true;
      if (isTop || at === dirname(at) || dirname(at) === personal) return false;
    }
  } catch {
    return true;
  }
}
