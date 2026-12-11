import { checkCacheMs } from "./agent-checks.ts";
import { loginShellReader } from "./agent-environment.ts";
import { agents } from "./agents.ts";
import { runCli } from "./cli.ts";
import { systemHostName } from "./machine.ts";
import { modelList } from "./dictation/models.ts";
import { createHandlers } from "./methods.ts";
import { migrations } from "./migrations.ts";
import { maxProjects } from "./projects.ts";
import { idleCloseMs, maxSessions } from "./sessions.ts";
import { firstTools } from "./tools/first-tools.ts";

await runCli(process.argv.slice(2), {
  migrations,
  handlers: (parts) =>
    createHandlers(parts, {
      maxProjects,
      maxSessions,
      idleCloseMs,
      checkCacheMs,
      adapters: agents,
      environment: loginShellReader,
      dictation: { list: modelList, program: () => ({ backend: "real" }) },
      serviceManager: true,
      tools: firstTools(),
    }),
  hostName: systemHostName,
});
