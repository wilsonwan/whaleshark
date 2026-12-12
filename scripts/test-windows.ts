import { execFileSync } from "node:child_process";
import { windowsTests } from "./windows-tests.ts";

if (process.platform !== "win32") throw new Error("The native SSH checks require Windows.");
for (const args of [
  ["--filter", "@whaleshark/desktop", "build"],
  ["test", ...windowsTests],
]) {
  execFileSync("pnpm", args, { stdio: "inherit", shell: true });
}
