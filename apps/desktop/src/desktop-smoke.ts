import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { smokePageFile } from "./closed-page-smoke.ts";
import { smokeGitFile } from "./smoke-page.ts";
import { checkDisplay, endOfElectron } from "../../../scripts/electron-process.ts";
import { runSmoke, type SmokeOptions } from "../../../scripts/smoke-server.ts";
import { desktopTimeoutMs, smokeResult } from "./smoke-timing.ts";
import { withSmokeMachine } from "./ssh/smoke-machine.ts";

export function desktopSmoke(options: SmokeOptions = {}, executable?: string) {
  const env = options.env ?? process.env;
  const display = checkDisplay(env);
  return runSmoke(
    ({ dataDir, userData, project, session }) =>
      withSmokeMachine(
        dataDir,
        async (machineEnv) => {
          const page = executable ? undefined : join(session, smokePageFile);
          if (page) {
            await writeFile(join(session, smokeGitFile), "Change to stage");
            await writeFile(page, "<p>Before</p>");
          }
          const started = Date.now();
          const end = await endOfElectron(
            [
              "--smoke",
              ...(display.virtual ? ["--smoke-shown"] : []),
              `--smoke-user-data=${userData}`,
              `--smoke-project=${project}`,
              ...(page ? [`--smoke-page=${page}`] : []),
              `--data-dir=${dataDir}`,
            ],
            { display, executable, timeoutMs: desktopTimeoutMs, env: machineEnv },
          );
          const { passed, report } = smokeResult(userData, started, end);
          if (options.report) options.report(report);
          else process.stderr.write(report);
          return passed ? 0 : end.code || 1;
        },
        options,
      ),
    options,
  );
}
