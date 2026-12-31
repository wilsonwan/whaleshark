import { spawn, type IPtyForkOptions } from "node-pty";
import { programs } from "../program.ts";

export function startPty(
  command: string,
  args: readonly string[],
  options: IPtyForkOptions,
  system = programs,
) {
  const start = system.start(command, args, options.env, options.cwd);
  // node-pty quotes each array element on Windows. A string keeps cmd's quoting intact.
  const words = start.options.windowsVerbatimArguments ? start.args.join(" ") : [...start.args];
  return spawn(start.command, words, { ...options, ...start.options });
}
