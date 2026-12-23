import { realpathSync } from "node:fs";
import { join } from "node:path";
import { findRunningBundle } from "../bundle/install.ts";
import { nodeFileName } from "../bundle/manifest.ts";
import { exitCode } from "../exit.ts";
import { hubTakeLine } from "../hub/program.ts";
import { defaultDataDir } from "../paths.ts";
import { programDir } from "../service.ts";

export interface PhoneProgram {
  node: string;
  entry: string;
  /** Undefined for the default data folder. */
  dataDir: string | undefined;
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** The program that a one-time key runs: the installed server through its `current` link. */
export function phoneProgram(context: {
  entry: string;
  node: string;
  dataDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
}): PhoneProgram {
  const { entry, node, home, env } = context;
  const dataDir = context.dataDir === realPath(defaultDataDir(home)) ? undefined : context.dataDir;
  const bundle = findRunningBundle(entry);
  if (!bundle) return { node, entry, dataDir };
  const current = join(programDir({ env, home }), "current");
  const folder = realPath(current) === realPath(bundle.dir) ? current : bundle.dir;
  return {
    node: join(folder, nodeFileName),
    entry: join(folder, bundle.manifest.entry),
    dataDir,
  };
}

/** A path as a word for `sh`, inside single quotes, inside the double quotes of a key's option. */
function word(path: string): string {
  if (!/^[A-Za-z0-9/._+@,:= -]+$/.test(path))
    throw new RangeError(`The path ${path} holds a character that authorized_keys cannot hold`);
  return path.replaceAll(" ", "\\ ");
}

/** Throws a RangeError for a path that the line cannot hold. */
function start(name: string, { node, entry, dataDir }: PhoneProgram, id: string): string {
  const option = dataDir === undefined ? "" : ` --data-dir ${word(dataDir)}`;
  return `exec ${word(node)} ${word(entry)} ${name} ${id}${option}`;
}

/** How many programs one computer that joined the hub can run there at once. */
export const maxHubPrograms = 4;

/**
 * Prints the process group of each process that has `id` among its arguments. The SSH server
 * starts every command in a group of its own, so a group is one command, whatever shells it uses.
 */
const groupsWith = (id: string, platform: NodeJS.Platform): string =>
  platform === "linux"
    ? `grep -lsF ${id} /proc/[0-9]*/cmdline | while IFS=/ read -r _ _ p _; do ` +
      `read -r s </proc/$p/stat && set -- \${s##*\\)} && echo $3; done 2>/dev/null`
    : `ps -Aww -o pgid= -o args= | grep -F ${id} | while read -r g _; do echo $g; done`;

export const pairCommand = (program: PhoneProgram, id: string) =>
  `sh -c '${start("pair", program, id)}'`;

/** Free of double quotes, because earlier versions do not know a line with one as their own. */
export function hubTakeCommand(
  program: PhoneProgram,
  id: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const count = `n=$(${groupsWith(id, platform)} | sort -u | wc -l)`;
  const refuse = `{ echo ${hubTakeLine("busy").trim()}; exit ${exitCode.failed}; }`;
  const run = start("hub-take", program, id);
  return `sh -c '${count}; [ $n -ge 1 ] && [ $n -le ${maxHubPrograms} ] || ${refuse}; ${run}'`;
}
