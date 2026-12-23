import { execFileSync } from "node:child_process";
import { wslServers } from "./wsl-servers.ts";
import { makeWslSystem, removeWslSystem, wslSystem, wslTest } from "./wsl-system.ts";

if (process.platform !== "win32") throw new Error("The check of WSL requires Windows.");
makeWslSystem();
try {
  execFileSync("pnpm", ["exec", "vp", "test", "run", wslTest.replaceAll("\\", "/")], {
    stdio: "inherit",
    shell: true,
    env: {
      ...process.env,
      WHALESHARK_WSL_SYSTEM: wslSystem,
      WHALESHARK_WSL_SERVERS: wslServers,
    },
  });
} finally {
  removeWslSystem();
}
