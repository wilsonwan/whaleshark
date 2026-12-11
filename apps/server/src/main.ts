import { runCli } from "./cli.ts";
import { migrations } from "./migrations.ts";

await runCli(process.argv.slice(2), migrations);
