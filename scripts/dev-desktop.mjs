import { createServer } from "vite-plus";
import { spawnSync, spawn } from "node:child_process";
import { createRequire } from "node:module";

delete process.env.ELECTRON_RUN_AS_NODE;
const build = spawnSync("pnpm", ["--filter", "@whaleshark/desktop", "build"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (build.status !== 0) process.exit(build.status ?? 1);
const server = await createServer({ root: "apps/web", server: { open: false } });
await server.listen();
const requireDesktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const child = spawn(
  requireDesktop("electron"),
  ["apps/desktop", `--web-dev-port=${new URL(server.resolvedUrls.local[0]).port}`],
  {
    stdio: "inherit",
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill());
try {
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
} finally {
  await server.close();
}
