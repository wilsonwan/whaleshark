import { parseArgs } from "node:util";
import { exitCode } from "./exit.ts";
import type { Migration } from "./migrations.ts";
import { resolveDataDir } from "./paths.ts";
import { fail, runServer } from "./server.ts";
import { defaultServiceContext, install, status, uninstall } from "./service.ts";

export const usage = `Usage: pnpm server <command> [options]

Commands:
  run [--data-dir <path>]     Run the server in the foreground until it is stopped.
  install                     Install the user service and start it.
  uninstall                   Stop the user service and remove it.
  status [--data-dir <path>]  Report the user service and whether a server answers.

The data folder is ~/.whaleshark unless --data-dir gives another one.`;

export type Command =
  | { name: "run" | "status"; dataDir: string | undefined }
  | { name: "install" | "uninstall" };

/** Parses the arguments into a command, or returns the reason they are wrong. */
export function parseCommand(argv: readonly string[]): Command | { error: string } {
  const [name, ...rest] = argv;
  if (name === undefined) return { error: "No command given." };
  if (name !== "run" && name !== "status" && name !== "install" && name !== "uninstall") {
    return { error: `Unknown command: ${name}` };
  }
  const takesDataDir = name === "run" || name === "status";
  let values: { "data-dir"?: string };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: takesDataDir ? { "data-dir": { type: "string" } } : {},
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { error: (error as Error).message };
  }
  if (!takesDataDir) return { name };
  const dataDir = values["data-dir"];
  if (dataDir === "") return { error: "The option --data-dir needs a path." };
  return { name, dataDir };
}

/** Runs a command, with the server's list of migrations, and ends the process with its exit code. */
export async function runCli(
  argv: readonly string[],
  migrations: readonly Migration[],
): Promise<void> {
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  const command = parseCommand(argv);
  if ("error" in command) {
    process.stderr.write(`${command.error}\n\n${usage}\n`);
    process.exitCode = exitCode.usage;
    return;
  }
  switch (command.name) {
    case "run":
      await runServer(resolveDataDir(command.dataDir), migrations);
      break;
    case "install":
      process.exitCode = install(defaultServiceContext());
      break;
    case "uninstall":
      process.exitCode = uninstall(defaultServiceContext());
      break;
    case "status":
      process.exitCode = await status(defaultServiceContext(), resolveDataDir(command.dataDir));
      break;
  }
}
