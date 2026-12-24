import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { AgentEnvironment } from "../agent-environment.ts";

/** Where an agent finds skills, and what the person writes to use one. */
export interface AgentSkills {
  /**
   * The folders with skills, the one that wins for a name first. `within` holds the folders of the
   * project from the working folder up, and none while the project is not trusted.
   */
  folders(home: string, env: AgentEnvironment, within: readonly string[]): readonly string[];
  /** Whether a skill is called as its folder, whatever its file says. */
  namedByFolder?: true;
  /** Stands before the name of a skill, as in `/skill:name`. */
  prefix?: string;
}

const homeOf = (home: string, env: AgentEnvironment) => env.HOME || home || homedir();
const inside = (folders: readonly string[], ...names: string[]) =>
  folders.flatMap((folder) => names.map((name) => join(folder, name)));

export const claudeCodeSkills: AgentSkills = {
  folders(home, env, within) {
    const own = env.CLAUDE_CONFIG_DIR;
    const person = own && isAbsolute(own) ? own : join(homeOf(home, env), ".claude");
    return [join(person, "skills"), ...inside(within, ".claude/skills")];
  },
};

export const codexSkills: AgentSkills = {
  folders: (home, env, within) => [
    ...inside(within, ".agents/skills", ".codex/skills"),
    join(homeOf(home, env), ".agents/skills"),
    join(env.CODEX_HOME || join(homeOf(home, env), ".codex"), "skills"),
  ],
};

export const openCodeSkills: AgentSkills = {
  folders: (home, env, within) => [
    ...inside(within, ".opencode/skills"),
    join(env.XDG_CONFIG_HOME || join(homeOf(home, env), ".config"), "opencode/skills"),
    ...inside(within, ".agents/skills", ".claude/skills"),
    ...inside([homeOf(home, env)], ".agents/skills", ".claude/skills"),
  ],
  namedByFolder: true,
};

export const copilotSkills: AgentSkills = {
  folders: (home, env, within) => [
    ...inside(within, ".github/skills", ".claude/skills", ".agents/skills"),
    ...inside([homeOf(home, env)], ".copilot/skills", ".agents/skills"),
  ],
};

export const piSkills = (own: (env: AgentEnvironment) => string): AgentSkills => ({
  folders: (home, env, within) => [
    join(own(env), "skills"),
    join(homeOf(home, env), ".agents/skills"),
    ...inside(within, ".pi/skills", ".agents/skills"),
  ],
  prefix: "skill:",
});

/** The working folder and those above it, up to the top of its repository. */
export async function foldersOfProject(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (let at = folder; ; at = dirname(at)) {
    found.push(at);
    if (await stat(join(at, ".git")).catch(() => undefined)) return found;
    if (dirname(at) === at) return [folder];
  }
}
