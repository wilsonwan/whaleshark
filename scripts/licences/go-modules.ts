import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Licence } from "../../apps/web/src/licences/list.ts";

export interface GoModule {
  name: string;
  version: string;
  licence: string;
  text: string;
}

export const goModulesPath = fileURLToPath(new URL("go-modules.json", import.meta.url));

export function readGoModules(): GoModule[] {
  return JSON.parse(readFileSync(goModulesPath, "utf8")) as GoModule[];
}

/** The entries of what is in the program that brings guests in from outside. */
export function goModuleEntries(modules: readonly GoModule[] = readGoModules()): Licence[] {
  return modules.map(({ name, version, licence, text }) => ({
    name,
    version,
    licence,
    places: ["Server"],
    downloaded: true,
    source: name === "Go" ? "https://go.dev" : `https://pkg.go.dev/${name}@v${version}`,
    note: "It is in the program that connects guest links to Tailscale. That program is a download of its own and not in the server.",
    text,
  }));
}
