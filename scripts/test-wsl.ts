import { execFileSync } from "node:child_process";
import { wslServers } from "./wsl-servers.ts";
import {
  prepareWslSystem,
  removeWsl,
  removeWslSystem,
  wslPhonesTest,
  wslSetupTest,
  wslSystem,
  wslTest,
} from "./wsl-system.ts";

if (process.platform !== "win32") throw new Error("The check of WSL requires Windows.");
if (!process.env.GITHUB_ACTIONS)
  throw new Error("The check removes WSL and its Linux systems, so it runs only in CI.");

function test(file: string, env: NodeJS.ProcessEnv) {
  execFileSync("pnpm", ["exec", "vp", "test", "run", file.replaceAll("\\", "/")], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...env },
  });
}

removeWsl();
test(wslSetupTest, { WHALESHARK_WSL_SETUP: "1" });
prepareWslSystem();
try {
  for (const file of [wslTest, wslPhonesTest])
    test(file, { WHALESHARK_WSL_SYSTEM: wslSystem, WHALESHARK_WSL_SERVERS: wslServers });
} finally {
  removeWslSystem();
}
