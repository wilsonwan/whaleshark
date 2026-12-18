import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

/** The real folder of the package as Node finds it from a folder, if it is installed. */
export function installedPackage(from: string, name: string): string | undefined {
  const paths = createRequire(join(from, "package.json")).resolve.paths(name) ?? [];
  for (const folder of paths) {
    const candidate = join(folder, name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  return undefined;
}

export function findPackage(from: string, name: string): string {
  const folder = installedPackage(from, name);
  if (folder === undefined) throw new Error(`Cannot find the package ${name} from ${from}`);
  return folder;
}
