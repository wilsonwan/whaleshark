import { runElectron } from "../../../scripts/electron-process.ts";
import { runSmoke, type SmokeOptions } from "../../../scripts/smoke-server.ts";
import { withSmokeMachine } from "./ssh/smoke-machine.ts";

export function desktopSmoke(options: SmokeOptions = {}, executable?: string) {
  const env = options.env ?? process.env;
  const headless = process.platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  return runSmoke(
    ({ dataDir, userData, project }) =>
      withSmokeMachine(
        dataDir,
        (machineEnv) =>
          runElectron(
            [
              "--smoke",
              `--smoke-user-data=${userData}`,
              `--smoke-project=${project}`,
              `--data-dir=${dataDir}`,
            ],
            { headless, executable, timeoutMs: 90000, env: machineEnv },
          ),
        options,
      ),
    options,
  );
}
