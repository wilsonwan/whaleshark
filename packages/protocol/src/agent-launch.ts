import { z } from "zod";
import { acpCommand } from "./custom-acp.ts";
import { hostPathKind } from "./host-paths.ts";

export const usualCommands = {
  claudecode: "claude",
  codex: "codex",
  antigravity: "agy",
  pi: "pi",
  opencode: "opencode",
  copilot: "copilot",
  grok: "grok",
};

export function localAbsolutePath(path: string) {
  const kind = hostPathKind(path);
  return kind === "drive" || (kind === "posix" && !/^\/[\\/]/.test(path));
}

export const agentLaunch = z.object({
  command: acpCommand.shape.command
    .refine(
      (command) =>
        localAbsolutePath(command) ||
        (command.trim() !== "" && command !== "." && command !== ".." && !/[\\/:]/.test(command)),
      "Use a program name or an absolute path on this computer.",
    )
    .nullable(),
  args: acpCommand.shape.args,
});
export type AgentLaunch = z.output<typeof agentLaunch>;

const agent = z.string().refine((id) => Object.hasOwn(usualCommands, id));
export const launchMethods = {
  "agents.getLaunch": { params: z.object({ agent }), result: agentLaunch },
  "agents.setLaunch": { params: agentLaunch.extend({ agent }), result: agentLaunch },
};
