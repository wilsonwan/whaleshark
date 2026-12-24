import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import { temporaryFolder } from "./test-support.ts";
import { holdsSomethingToTrust } from "./to-trust.ts";

let home: string, folder: string;

beforeEach(async () => {
  const { path, remove } = await temporaryFolder();
  onTestFinished(remove);
  home = join(path, "home");
  folder = join(home, "code/atlas");
  mkdirSync(folder, { recursive: true });
});

function put(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
}
const holds = (at = folder) => holdsSomethingToTrust(at, home);

test.each([
  "AGENTS.md",
  "agents.md",
  "AGENTS.override.md",
  "AGENT.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "GEMINI.md",
  "CONTEXT.md",
  "GROK.md",
  "copilot-instructions.md",
  ".claude/settings.json",
  ".codex/config.toml",
  ".opencode/plugins/a.js",
  "opencode.json",
  "opencode.jsonc",
  ".mcp.json",
  ".vscode/mcp.json",
  ".agents/skills/a/SKILL.md",
  ".agent/rules/a.md",
  "_agents/rules/a.md",
  "_agent/rules/a.md",
  ".gemini/settings.json",
  ".grok/settings.json",
  ".pi/settings.json",
  ".cursor/rules/a.mdc",
  ".cursorrules",
  ".github/copilot-instructions.md",
  ".github/instructions/a.instructions.md",
  ".github/hooks/a.json",
  ".github/lsp.json",
])("%s is something to trust", async (name) => {
  put(join(folder, "README.md"));
  put(join(folder, ".github/workflows/ci.yml"));
  put(join(folder, ".vscode/settings.json"));
  put(join(folder, "docs/agents.txt"));
  expect(await holds()).toBe(false);
  put(join(folder, name));
  expect(await holds()).toBe(true);
});

test("folders above count up to the top of the repository", async () => {
  const inside = join(folder, "services/api");
  mkdirSync(inside, { recursive: true });
  mkdirSync(join(folder, ".git"));
  put(join(home, "code/CLAUDE.md"));
  expect(await holds(inside)).toBe(false);
  put(join(folder, "CLAUDE.md"));
  expect(await holds(inside)).toBe(true);
});

test("what Codex reads in the main checkout counts in a linked worktree", async () => {
  const main = join(home, "main");
  put(join(main, "api/README.md"));
  put(join(folder, "api/README.md"));
  writeFileSync(join(folder, ".git"), `gitdir: ${main}/.git/worktrees/atlas\n`);
  expect(await holds(join(folder, "api"))).toBe(false);
  put(join(main, "CLAUDE.md"));
  expect(await holds(join(folder, "api"))).toBe(false);
  put(join(main, "api/.codex/hooks.json"));
  expect(await holds(join(folder, "api"))).toBe(true);
  expect(await holds()).toBe(false);
});

test("the .git file of a worktree or a submodule does not end the search", async () => {
  put(join(folder, ".git"));
  expect(await holds()).toBe(false);
  put(join(home, "code/AGENTS.md"));
  expect(await holds()).toBe(true);
});

test("without a repository the search ends below the home folder", async () => {
  put(join(home, ".claude/settings.json"));
  expect(await holds()).toBe(false);
  expect(await holds(home)).toBe(true);
  put(join(home, "code/GEMINI.md"));
  expect(await holds()).toBe(true);
});

test("what cannot be told counts as something to trust", async () => {
  expect(await holds(join(folder, "missing"))).toBe(true);
  const file = join(folder, "file");
  put(file);
  expect(await holds(file)).toBe(true);
  symlinkSync(join(home, "elsewhere"), join(folder, ".github"));
  expect(await holds()).toBe(true);
  rmSync(join(folder, ".github"));
  expect(await holds()).toBe(false);
  symlinkSync("missing", join(folder, "CLAUDE.md"));
  expect(await holds()).toBe(true);
});

test("a link to the folder is followed to where the agent really starts", async () => {
  const link = join(home, "link");
  symlinkSync(folder, link);
  expect(await holds(link)).toBe(false);
  put(join(home, "code/CLAUDE.md"));
  expect(await holds(link)).toBe(true);
});
