import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "vite-plus";
import { devDataDirOrExit } from "./dev-instance.ts";
import { restartDevExitCode } from "../apps/desktop/src/window-channels.ts";
import { runElectron } from "./electron-process.ts";

const dataDir = devDataDirOrExit(fileURLToPath(new URL("..", import.meta.url)), homedir());

const build = spawnSync("pnpm", ["--filter", "@whaleshark/desktop", "build"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (build.status !== 0) process.exit(build.status ?? 1);
const server = await createServer({ root: "apps/web", server: { open: false } });
try {
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error("The web dev server has no local URL");
  console.log(`Data folder: ${dataDir}`);
  const args = [`--web-dev-port=${new URL(url).port}`, `--data-dir=${dataDir}`];
  let code: number;
  do {
    code = await runElectron(args);
  } while (code === restartDevExitCode);
  process.exitCode = code;
} finally {
  await server.close();
}
