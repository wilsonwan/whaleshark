import { spawnSync } from "node:child_process";
import { createServer } from "vite-plus";
import { runElectron } from "./electron-process.ts";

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
  process.exitCode = await runElectron([`--web-dev-port=${new URL(url).port}`]);
} finally {
  await server.close();
}
