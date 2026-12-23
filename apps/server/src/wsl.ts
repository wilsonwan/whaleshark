import { release } from "node:os";

/** Whether this Linux runs in WSL. `kernel` is its release, as `uname -r` gives it. */
export function runsInWsl(kernel = release()): boolean {
  return /microsoft/i.test(kernel);
}

/** The folder with the home folders of Windows, when this Linux runs in WSL. */
export function windowsHomes(kernel = release()): string | undefined {
  return runsInWsl(kernel) ? "/mnt/c/Users" : undefined;
}
