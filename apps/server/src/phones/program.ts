import { realpathSync } from "node:fs";
import { join } from "node:path";
import { findRunningBundle } from "../bundle/install.ts";
import { nodeFileName } from "../bundle/manifest.ts";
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
function keyCommand(name: string, { node, entry, dataDir }: PhoneProgram, id: string): string {
  const option = dataDir === undefined ? "" : ` --data-dir ${word(dataDir)}`;
  return `sh -c 'exec ${word(node)} ${word(entry)} ${name} ${id}${option}'`;
}

export const pairCommand = (program: PhoneProgram, id: string) => keyCommand("pair", program, id);
export const hubTakeCommand = (program: PhoneProgram, id: string) =>
  keyCommand("hub-take", program, id);
