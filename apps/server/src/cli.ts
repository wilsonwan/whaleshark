import { parseArgs } from "node:util";
import { findRunningBundle, installBundle } from "./bundle/install.ts";
import { ExitError, exitCode } from "./exit.ts";
import { entryPath, resolveDataDir } from "./paths.ts";
import { fail, runServer, type ServerSetup } from "./server.ts";
import {
  defaultServiceContext,
  install,
  status,
  uninstall,
  type ServiceContext,
} from "./service.ts";

export const usage = `Usage: pnpm server <command> [options]

Commands:
  run [--data-dir <path>]     Run the server in the foreground until it is stopped.
  install                     Install the user service and start it. From a bundle, first
                              copy the bundle into the program folder.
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

/**
 * Installs the user service for the server that runs `entry`: from the bundle it belongs to, or
 * for the checkout it is in. Returns the exit code.
 */
export function runInstall(entry: string, context: ServiceContext): number {
  try {
    const bundle = findRunningBundle(entry);
    return bundle === undefined ? install(context) : installBundle(context, bundle);
  } catch (error) {
    if (!(error instanceof ExitError)) throw error;
    context.err(error.message);
    return error.exitCode;
  }
}

/** Runs a command, with what the server is built from, and ends the process with its exit code. */
export async function runCli(argv: readonly string[], setup: ServerSetup): Promise<void> {
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  const command = parseCommand(argv);
  if ("error" in command) {
    process.stderr.write(`${command.error}\n\n${usage}\nExiting with code ${exitCode.usage}\n`);
    process.exitCode = exitCode.usage;
    return;
  }
  switch (command.name) {
    case "run":
      await runServer(resolveDataDir(command.dataDir), setup);
      break;
    case "install":
      process.exitCode = runInstall(entryPath, defaultServiceContext());
      break;
    case "uninstall":
      process.exitCode = uninstall(defaultServiceContext());
      break;
    case "status":
      process.exitCode = await status(defaultServiceContext(), resolveDataDir(command.dataDir));
      break;
  }
}
