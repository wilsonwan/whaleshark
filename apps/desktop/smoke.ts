import { runElectron } from "../../scripts/electron-process.ts";
import { runSmoke } from "../../scripts/smoke-server.ts";
import { withSmokeMachine } from "./src/ssh/smoke-machine.ts";

const headless =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
// The app runs against a real server on a temporary data folder, which the smoke script starts
// for its own check. The app itself never starts a server.
process.exitCode = await runSmoke(({ dataDir, userData, project }) =>
  withSmokeMachine(dataDir, (env) =>
    runElectron(
      [
        "--smoke",
        `--smoke-user-data=${userData}`,
        `--smoke-project=${project}`,
        `--data-dir=${dataDir}`,
      ],
      { headless, timeoutMs: 90_000, env },
    ),
  ),
);
