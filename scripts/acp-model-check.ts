import { plainText } from "../apps/server/src/clean-text.ts";
import { userInfo } from "node:os";
import { readLoginShellEnvironment, userShell } from "../apps/server/src/agent-environment.ts";
import { initializeParams, validateInitialize, locateProgram } from "../apps/server/src/acp.ts";
import { isolatedAcp } from "../apps/server/src/acp-listing.ts";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { readId } from "../apps/server/src/acp-answers.ts";
import { systemSessionClock as clock } from "../apps/server/src/timeline.ts";
import { isFields } from "./claude-code-check.ts";

export async function agentSessionIds(
  hooks: AcpHooks,
  home: string,
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const env = await readLoginShellEnvironment({
    env: environment,
    shell: userShell(environment, () => userInfo().shell ?? undefined),
    folder: home,
    clock,
  });
  const program = locateProgram(hooks, env);
  const failed = new Error("Could not compare the agent's sessions.");
  if (!program) throw failed;
  return isolatedAcp(
    hooks,
    { clean: plainText, env, signal },
    clock,
    async () => program,
    initializeParams(hooks),
    (reply) => validateInitialize(hooks, reply),
    {
      initialized: async (_, ask) => {
        const ids = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await ask("session/list", { cursor });
          if (!isFields(page) || !Array.isArray(page.sessions)) throw failed;
          for (const item of page.sessions as unknown[]) {
            const id = isFields(item) && readId(item.sessionId);
            if (!id || ids.has(id) || ids.size >= 10000) throw failed;
            ids.add(id);
          }
          if (page.nextCursor == null) return ids;
          cursor = readId(page.nextCursor);
          if (!cursor || !page.sessions.length) throw failed;
        } while (cursor);
        return ids;
      },
    },
  );
}
