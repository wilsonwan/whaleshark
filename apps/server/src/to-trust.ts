import { readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * What the agents this server knows read by themselves in a folder where they start, in lower case.
 * Some read the files of others too, so each name counts for every agent. Taken from Claude Code,
 * Codex 0.180, OpenCode, Copilot CLI, Grok, Antigravity and Pi as of December 2026.
 */
const readByAgents = new Set([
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
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (isRead(name)) return { holds: true, isTop };
    // A linked worktree and a submodule have a file there, and may lie in another repository.
    if (name === ".git" && entry.isDirectory()) isTop = true;
    const inside = readInside.get(name);
    if (inside && entry.isSymbolicLink()) return { holds: true, isTop };
    if (inside && entry.isDirectory())
      for (const inner of await lowerNames(join(folder, entry.name)))
        if (inside.has(inner)) return { holds: true, isTop };
  }
  return { holds: false, isTop };
}

/**
 * Whether an agent that starts in the folder reads something there by itself, or in the folders
 * above it up to the top of the repository. Without a repository that is up to the `home` folder,
 * whose own files belong to the person. True when it cannot tell.
 */
export async function holdsSomethingToTrust(folder: string, home: string): Promise<boolean> {
  try {
    const personal = await realpath(home).catch(() => home);
    for (let at = await realpath(folder); ; at = dirname(at)) {
      const { holds, isTop } = await holdsHere(at);
      if (holds) return true;
      if (isTop || at === dirname(at) || dirname(at) === personal) return false;
    }
  } catch {
    return true;
  }
}
