import { chosenPart } from "./wsl-check.ts";

if (process.platform !== "win32") throw new Error("The check of WSL requires Windows.");
if (!process.env.GITHUB_ACTIONS)
  throw new Error("The check removes WSL and its Linux systems, so it runs only in CI.");

chosenPart(process.argv.slice(2))();
