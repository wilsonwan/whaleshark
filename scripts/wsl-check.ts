import { execFileSync } from "node:child_process";
import { wslServers } from "./wsl-servers.ts";
import {
  prepareWslSystem,
  removeWsl,
  removeWslSystem,
  wslPhonesTest,
  wslSetupTest,
  wslSystem,
  wslTest,
} from "./wsl-system.ts";

function test(file: string, env: NodeJS.ProcessEnv) {
  execFileSync("pnpm", ["exec", "vp", "test", "run", file.replaceAll("\\", "/")], {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, ...env },
  });
}

const prepared = { WHALESHARK_WSL_SYSTEM: wslSystem, WHALESHARK_WSL_SERVERS: wslServers };

/** The parts of the check of WSL, in the order in which they build on each other. */
export const wslParts = {
  "remove-wsl": removeWsl,
  setup: () => test(wslSetupTest, { WHALESHARK_WSL_SETUP: "1" }),
  prepare: prepareWslSystem,
  app: () => test(wslTest, prepared),
  phones: () => test(wslPhonesTest, prepared),
  "remove-system": removeWslSystem,
};

export function chosenPart(
  args: readonly string[],
  parts: Readonly<Record<string, () => void>> = wslParts,
): () => void {
  const [name = "", ...rest] = args;
  const part = Object.hasOwn(parts, name) ? parts[name] : undefined;
  if (!part || rest.length > 0)
    throw new Error(`Name one part of the check of WSL: ${Object.keys(parts).join(", ")}.`);
  return part;
}
