import {
  errorCode,
  skillTextFeature,
  type GitTarget,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { AgentAdapter } from "../adapter.ts";
import type { AgentEnvironment } from "../agent-environment.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import type { AgentVariableValues } from "../variables.ts";
import { foldersOfProject } from "./folders.ts";
import { listSkills, readSkillText } from "./read.ts";

export interface SkillsOptions {
  adapters: readonly Pick<AgentAdapter, "id" | "skills">[];
  home: string;
  commands: (session: string, agent: string) => Result<"sessions.commands"> | undefined;
  environment: () => Promise<AgentEnvironment>;
  variables: (agent: string) => AgentVariableValues;
  /** The working folder, and whether its project is trusted. */
  folder: (target: GitTarget) => Promise<{ path: string; trusted: boolean }>;
}

export function skillsHandlers(options: SkillsOptions) {
  async function resolve({ agent, target }: ParsedParams<"skills.list">) {
    const { path, trusted } = await options.folder(target);
    const how = options.adapters.find(({ id }) => id === agent)?.skills;
    if (!how) return;
    const reported =
      agent === "codex" && target.session ? options.commands(target.session, agent) : undefined;
    const enabled = reported?.known
      ? reported.commands
          .filter((command) => command.skill)
          .map(({ canInsertText: _, ...skill }) => skill)
      : undefined;
    const folders = async () => {
      try {
        const env = { ...(await options.environment()), ...options.variables(agent).env };
        const within = trusted ? await foldersOfProject(path) : [];
        return how.folders(options.home, env, within);
      } catch {
        throw new MethodError(
          errorCode.failed,
          "Could not find the agent's skill folders. Try again.",
        );
      }
    };
    return { how, enabled, folders };
  }

  return {
    async "skills.list"(
      params: ParsedParams<"skills.list">,
      call: Pick<Call, "features">,
    ): Promise<Result<"skills.list">> {
      const found = await resolve(params);
      if (!found) return { skills: [] };
      const { how, enabled, folders } = found;
      const offersText = call.features?.includes(skillTextFeature);
      if (enabled) {
        enabled.sort((a, b) => a.name.localeCompare(b.name));
        if (!offersText || !enabled.length) return { skills: enabled };
        let local: Set<string>;
        try {
          const { skills, localFailure } = await listSkills(await folders(), how);
          if (localFailure) return { skills: enabled, localFailure };
          local = new Set(skills.map((skill) => skill.name));
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          return { skills: enabled, localFailure: error.message };
        }
        return {
          skills: enabled.map((skill) =>
            local.has(skill.name) ? { ...skill, canInsertText: true } : skill,
          ),
        };
      }
      const listed = await listSkills(await folders(), how);
      if (offersText) return listed;
      return { skills: listed.skills.map(({ canInsertText: _, ...skill }) => skill) };
    },
    async "skills.read"(
      params: ParsedParams<"skills.read">,
      call: Pick<Call, "features">,
    ): Promise<Result<"skills.read">> {
      if (!call.features?.includes(skillTextFeature))
        throw new MethodError(errorCode.unsupported, "Inserting skill text is unavailable.");
      const found = await resolve(params);
      if (!found || (found.enabled && !found.enabled.some(({ name }) => name === params.name)))
        throw new MethodError(errorCode.notFound, "This skill is unavailable for this agent.");
      return { text: await readSkillText(await found.folders(), found.how, params.name) };
    },
  };
}
