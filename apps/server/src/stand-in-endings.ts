import { spawn } from "node:child_process";

const stdout = 1;
const stderr = 2;

function endWhileAProgramItStartedKeeps(pipe: typeof stdout | typeof stderr) {
  const keep = (own: number) => (own === pipe ? "inherit" : "ignore");
  const program = spawn("sleep", ["5"], {
    detached: true,
    stdio: ["ignore", keep(stdout), keep(stderr)],
  });
  program.once("spawn", () => process.kill(process.pid, "SIGKILL"));
}

process.on("SIGUSR2", () => endWhileAProgramItStartedKeeps(stderr));
process.on("SIGIO", () => endWhileAProgramItStartedKeeps(stdout));
