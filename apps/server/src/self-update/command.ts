import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { errorLine } from "../attach.ts";
import { findRunningBundle } from "../bundle/install.ts";
import { exitCode } from "../exit.ts";
import { log } from "../log.ts";
import { defaultDataDir, entryPath, socketPathFor } from "../paths.ts";
import { defaultServiceContext } from "../service.ts";
import { readJob } from "./job.ts";
import { runUpdate, updateTimes } from "./run.ts";
import { WorkWatch } from "./work.ts";

/** Runs the update that a hand-over left in a folder, from the bundle it installs. */
export async function runUpdateCommand(args: readonly string[]): Promise<void> {
  const {
    positionals: [dir],
  } = parseArgs({ args: [...args], strict: true, allowPositionals: true });
  const bundle = findRunningBundle(entryPath);
  if (dir === undefined || bundle === undefined) {
    process.stderr.write(errorLine("update: an app starts this from a server it downloaded"));
    process.exitCode = exitCode.usage;
    return;
  }
  const job = readJob(dir);
  if (job.version !== bundle.manifest.version)
    throw new Error(`This is server ${bundle.manifest.version}, not ${job.version}`);
  process.on("SIGTERM", () => process.exit(0));
  const context = { ...defaultServiceContext(), out: log, err: log };
  const socketPath = socketPathFor(defaultDataDir(context.home));
  await runUpdate({
    context,
    job,
    bundle,
    entry: entryPath,
    socketPath,
    work: new WorkWatch(socketPath),
    times: updateTimes,
    now: () => performance.now(),
    sleep: (ms) => sleep(ms),
    log,
  });
}
