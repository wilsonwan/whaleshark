import { release } from "node:os";

/** Whether this Linux runs in WSL. `kernel` is its release, as `uname -r` gives it. */
export function runsInWsl(kernel = release()): boolean {
  return /microsoft/i.test(kernel);
}
