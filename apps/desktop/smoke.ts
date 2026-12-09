import { runElectron } from "../../scripts/electron-process.ts";

const headless =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
process.exitCode = await runElectron(["--smoke"], { headless, timeoutMs: 30_000 });
