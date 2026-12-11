import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runElectron } from "../../scripts/electron-process.ts";
import { withSmokeServer } from "../../scripts/smoke-server.ts";

const headless =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const userData = await mkdtemp(join(tmpdir(), "whaleshark-smoke-"));
try {
  // The app runs against a real server on a temporary data folder, which the smoke script
  // starts for its own check. The app itself never starts a server.
  process.exitCode = await withSmokeServer((dataDir) =>
    runElectron(["--smoke", `--smoke-user-data=${userData}`, `--data-dir=${dataDir}`], {
      headless,
      timeoutMs: 30_000,
    }),
  );
} finally {
  await rm(userData, { recursive: true, force: true });
}
