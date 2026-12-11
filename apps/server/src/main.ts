import { agents } from "./agents.ts";
import { runCli } from "./cli.ts";
import { systemHostName } from "./machine.ts";
import { createHandlers } from "./methods.ts";
import { migrations } from "./migrations.ts";
import { maxProjects } from "./projects.ts";
import { maxSessions } from "./sessions.ts";

await runCli(process.argv.slice(2), {
  migrations,
  handlers: (parts) => createHandlers(parts, { maxProjects, maxSessions, adapters: agents }),
  hostName: systemHostName,
});
