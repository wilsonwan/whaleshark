import { spawn, type IPtyForkOptions } from "node-pty";
import { programs } from "../program.ts";

export function startPty(
  command: string,
  args: readonly string[],
  options: IPtyForkOptions,
  system = programs,
) {
  const start = system.start(command, args, options.env, options.cwd);
  // MSYS unescapes paired backslashes anywhere inside quotes. A string bypasses node-pty's C runtime quoting.
  const [flag, line] = start.args;
  const bashCommand =
    system.windows &&
    /(?:^|[\\/])bash\.exe$/i.test(start.command) &&
    flag === "-c" &&
    start.args.length === 2 &&
    line !== undefined;
  const words = start.options.windowsVerbatimArguments
    ? start.args.join(" ")
    : bashCommand
      ? '-c "' + line.replace(/[\\"]/g, "\\$&") + '"'
      : [...start.args];
  return spawn(start.command, words, { ...options, ...start.options });
}
