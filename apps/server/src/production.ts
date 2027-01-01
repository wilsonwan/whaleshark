import type { ServerSetup } from "./server.ts";
import { programsFor } from "./program.ts";
import { checkCacheMs } from "./agent-checks.ts";
import { environmentReader } from "./agent-environment.ts";
import { builtInAgents } from "./agents.ts";
import { systemHostName } from "./machine.ts";
import { modelList } from "./dictation/models.ts";
import { createHandlers } from "./methods.ts";
import { SessionMovePacking } from "./session-move-packing.ts";
import { migrations } from "./migrations.ts";
import { maxProjects } from "./projects.ts";
import { idleCloseMs, maxSessions } from "./sessions.ts";
import { gatherMs } from "./missions/together.ts";
import { firstTools } from "./tools/first-tools.ts";
import { systemSleepBlock } from "./awake/sleep-block.ts";
import { accountPhones } from "./phones/account.ts";
import { gitHubToolFor } from "./forge-github-tool-release.ts";

export const production: ServerSetup = {
  migrations,
  handlers: (parts) => {
    const platform = parts.platform ?? process.platform;
    const system = programsFor(platform);
    return createHandlers(parts, {
      maxProjects,
      maxSessions,
      idleCloseMs,
      gatherMs,
      checkCacheMs,
      adapters: builtInAgents,
      environment: environmentReader({ system }),
      environmentSystem: system,
      gitHubTool: { release: gitHubToolFor(platform, process.arch) },
      dictation: { list: modelList, program: () => ({ backend: "real" }) },
      tools: firstTools(undefined, platform),
      ...(!system.windows && {
        movePacking: (options) => new SessionMovePacking(options),
        serviceManager: true,
        sleepBlock: systemSleepBlock,
        phones: accountPhones(parts),
      }),
    });
  },
  hostName: systemHostName,
};
