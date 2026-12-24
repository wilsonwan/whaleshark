import { spawn } from "node:child_process";

process.on("SIGIO", () => {
  const program = spawn("sleep", ["5"], {
    detached: true,
    stdio: ["ignore", "inherit", "ignore"],
  });
  program.once("spawn", () => process.kill(process.pid, "SIGKILL"));
});
