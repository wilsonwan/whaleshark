import { runCli } from "./cli.ts";
import { systemHostName } from "./machine.ts";
import { createHandlers } from "./methods.ts";
import { migrations } from "./migrations.ts";
import { maxProjects } from "./projects.ts";

await runCli(process.argv.slice(2), {
  migrations,
  handlers: (parts) => createHandlers(parts, { maxProjects }),
  hostName: systemHostName,
});
