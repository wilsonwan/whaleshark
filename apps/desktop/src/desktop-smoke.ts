import { runElectron } from "../../../scripts/electron-process.ts";
import { runSmoke, type SmokeOptions } from "../../../scripts/smoke-server.ts";
import { desktopTimeoutMs, smokeReport } from "./smoke-timing.ts";
import { withSmokeMachine } from "./ssh/smoke-machine.ts";

export function desktopSmoke(options: SmokeOptions = {}, executable?: string) {
  const env = options.env ?? process.env;
  const headless = process.platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  return runSmoke(
    ({ dataDir, userData, project }) =>
      withSmokeMachine(
        dataDir,
        async (machineEnv) => {
          const started = Date.now();
          const code = await runElectron(
            [
              "--smoke",
              `--smoke-user-data=${userData}`,
              `--smoke-project=${project}`,
              `--data-dir=${dataDir}`,
            ],
            { headless, executable, timeoutMs: desktopTimeoutMs, env: machineEnv },
          );
          const report = smokeReport(userData, started, code === 0);
          if (options.report) options.report(report);
          else process.stderr.write(report);
          return code;
        },
        options,
      ),
    options,
  );
}
