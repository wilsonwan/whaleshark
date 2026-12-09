import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

delete process.env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)("electron");
const desktop = fileURLToPath(new URL(".", import.meta.url));
const virtualDisplay =
  process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
const posix = process.platform !== "win32";
const args = [desktop, "--smoke"];
const child = spawn(
  virtualDisplay ? "xvfb-run" : electron,
  virtualDisplay ? ["-a", electron, "--ozone-platform=x11", ...args] : args,
  { stdio: "inherit", detached: posix },
);
function stop() {
  if (!child.pid) return;
  try {
    if (posix) process.kill(-child.pid, "SIGKILL");
    else child.kill();
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
const timeout = setTimeout(() => {
  console.error("Desktop smoke check timed out");
  stop();
}, 30000);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
try {
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
} finally {
  clearTimeout(timeout);
  stop();
}
