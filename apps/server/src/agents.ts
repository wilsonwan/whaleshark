import type { AgentLaunches } from "./agent-launch.ts";
import { installedPi } from "./pi-program.ts";
import { acpAdapter, locateProgram } from "./acp.ts";
import type { AgentAdapter } from "./adapter.ts";
import { antigravity } from "./antigravity.ts";
import { claudeCodeAdapter, installedClaudeCode } from "./claude-code.ts";
import { ClaudeResets } from "./claude-code-resets.ts";
import { codexAdapter, installedCodex } from "./codex.ts";
import { grok } from "./grok.ts";
import { copilot } from "./copilot.ts";
import { installedOpenCode, openCodeAdapter } from "./opencode.ts";
import { piAdapter } from "./pi.ts";

export function builtInAgents(launches?: AgentLaunches): readonly AgentAdapter[] {
  const locate = (id: string, automatic: typeof installedPi) =>
    launches?.locate(id, automatic) ?? automatic;
  const acp = (hooks: typeof antigravity) =>
    acpAdapter(hooks, {
      locate: locate(hooks.id, (env, system) => locateProgram(hooks, env, system)),
    });
  const adapters = [
    claudeCodeAdapter({
      locate: locate("claudecode", installedClaudeCode),
      resets: new ClaudeResets(),
    }),
    codexAdapter({ locate: locate("codex", installedCodex) }),
    acp(antigravity),
    piAdapter(locate("pi", installedPi)),
    openCodeAdapter({ locate: locate("opencode", installedOpenCode) }),
    acp(copilot),
    acp(grok),
  ];
  if (!launches) return adapters;
  return adapters.map((adapter): AgentAdapter => ({
    ...adapter,
    get setup() {
      return launches.get(adapter.id).command ? { signIn: adapter.setup?.signIn } : adapter.setup;
    },
    async check(options, onModels) {
      const result = await adapter.check(options, onModels);
      const { command, args } = launches.get(adapter.id);
      if ((!command && !args.length) || result.state === "ready" || result.state === "signed-out")
        return result;
      return {
        ...result,
        message:
          "Check the command and arguments in Settings → Agents → " +
          adapter.name +
          " → Advanced. " +
          (command && result.state === "missing"
            ? "The configured program was not found or cannot run."
            : result.message),
      };
    },
    async open(options) {
      if (launches.get(adapter.id).command && !adapter.setup?.signIn?.program(options.env))
        throw new Error(
          "Program not found. Check Settings → Agents → " + adapter.name + " → Advanced.",
        );
      return adapter.open(options);
    },
  }));
}

export const agents = builtInAgents();
