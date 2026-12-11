import { runCli } from "./cli.ts";
import { systemHostName } from "./machine.ts";
import { createHandlers } from "./methods.ts";
import { migrations } from "./migrations.ts";

await runCli(process.argv.slice(2), {
  migrations,
  handlers: createHandlers,
  hostName: systemHostName,
});
