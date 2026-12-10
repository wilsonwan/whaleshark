import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runElectron } from "../../scripts/electron-process.ts";

const headless =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const userData = await mkdtemp(join(tmpdir(), "whaleshark-smoke-"));
try {
  process.exitCode = await runElectron(["--smoke", `--smoke-user-data=${userData}`], {
    headless,
    timeoutMs: 30_000,
  });
} finally {
  await rm(userData, { recursive: true, force: true });
}
