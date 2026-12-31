import { win32 } from "node:path";
import { localSystem } from "../../../packages/local-server/src/local-server.ts";
import { parseArgs } from "node:util";
import { phoneVariable } from "./attach.ts";
import { findRunningBundle, installBundle } from "./bundle/install.ts";
import { ExitError, exitCode } from "./exit.ts";
import { entryPath, resolveDataDir } from "./paths.ts";
import { runRollback } from "./rollback.ts";
import { forgetUpdates } from "./self-update/job.ts";
import { fail, runServer, type ServerSetup } from "./server.ts";
import {
  defaultServiceContext,
  install,
  status,
  serverStatus,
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
  record <question>           Say what was slow or failed on this computer. Begin with
                              record help.
  attach [--data-dir <path>]  Join standard input and output to the server's socket.
                              With --wait, give a server that starts time to open it.
  hold [--data-dir <path>]    Run until standard input ends and no agent works. The Windows
                              app keeps its Linux system open with it.
  pair [--data-dir <path>] <id>
                              Ask to let a phone in. A one-time key runs it over SSH.
  hub-take [--data-dir <path>] <id>
  link-take [--data-dir <path>] <id>
                              Take the notices of a computer. Its key runs it over SSH.
  guest-proof                 Start the program that serves guests, prove that it reaches
                              nothing of this computer, and end it.
  rollback [--dry-run] [--json]
                              Move the installed server back to the kept previous version,
                              restoring the database backup when the newer version migrated it.

The data folder is ~/.whaleshark unless --data-dir gives another one.`;

export type Command =
  | { name: "run" | "status"; dataDir: string | undefined }
  | { name: "install" | "uninstall" }
  | { name: "rollback"; dryRun: boolean; json: boolean };

/** Parses the arguments into a command, or returns the reason they are wrong. */
export function parseCommand(argv: readonly string[]): Command | { error: string } {
  const [name, ...rest] = argv;
  if (name === undefined) return { error: "No command given." };
  if (
    name !== "run" &&
    name !== "status" &&
    name !== "install" &&
    name !== "uninstall" &&
    name !== "rollback"
  ) {
    return { error: `Unknown command: ${name}` };
  }
  const takesDataDir = name === "run" || name === "status";
  let values: { "data-dir"?: string; "dry-run"?: boolean; json?: boolean };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: takesDataDir
        ? { "data-dir": { type: "string" } }
        : name === "rollback"
          ? { "dry-run": { type: "boolean" }, json: { type: "boolean" } }
          : {},
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return { error: (error as Error).message };
  }
  if (name === "rollback") {
    return { name, dryRun: values["dry-run"] ?? false, json: values.json ?? false };
  }
  if (!takesDataDir) return { name };
  const dataDir = values["data-dir"];
  if (dataDir === "") return { error: "The option --data-dir needs a path." };
  return { name, dataDir };
}

/** Installs from the bundle the entry belongs to, or for the checkout. Returns the exit code. */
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
export async function runCli(
  argv: readonly string[],
  setup: ServerSetup,
  system = localSystem(process.platform),
): Promise<void> {
  delete process.env[phoneVariable];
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
      forgetUpdates(defaultServiceContext());
      process.exitCode = uninstall(defaultServiceContext(), resolveDataDir(undefined));
      break;
    case "status":
      process.exitCode =
        system.platform === "win32"
          ? await serverStatus(
              command.dataDir === undefined
                ? resolveDataDir(undefined)
                : win32.resolve(command.dataDir),
              (line) => process.stdout.write(line + "\n"),
              system,
            )
          : await status(defaultServiceContext(), resolveDataDir(command.dataDir));
      break;
    case "rollback":
      process.exitCode = await runRollback(entryPath, defaultServiceContext(), command);
      break;
  }
}
