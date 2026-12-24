import type { GitTarget, ParsedParams, Result } from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import type { AgentVariableValues } from "../variables.ts";
import { foldersOfProject } from "./folders.ts";
import { readSkills } from "./read.ts";

export interface SkillsOptions {
  adapters: readonly AgentAdapter[];
  home: string;
  environment: () => Promise<AgentEnvironment>;
  variables: (agent: string) => AgentVariableValues;
  /** The working folder, and whether its project is trusted. */
  folder: (target: GitTarget) => Promise<{ path: string; trusted: boolean }>;
}

export function skillsHandlers(options: SkillsOptions) {
  /** A secret that cannot be read says nothing about where the skills are. */
  const variables = (agent: string) => {
    try {
      return options.variables(agent).env;
    } catch {
      return {};
    }
  };
  return {
    async "skills.list"({
      agent,
      target,
    }: ParsedParams<"skills.list">): Promise<Result<"skills.list">> {
      const { path, trusted } = await options.folder(target);
      const skills = options.adapters.find(({ id }) => id === agent)?.skills;
      if (!skills) return { skills: [] };
      const env = { ...(await options.environment()), ...variables(agent) };
      const within = trusted ? await foldersOfProject(path) : [];
      return { skills: await readSkills(skills.folders(options.home, env, within), skills) };
    },
  };
}
