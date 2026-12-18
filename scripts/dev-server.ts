import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { devDataDirOrExit, runServerCommand } from "./dev-instance.ts";

const dataDir = devDataDirOrExit(fileURLToPath(new URL("..", import.meta.url)), homedir());
console.log(`Data folder: ${dataDir}`);
process.exitCode = await runServerCommand(["run", "--data-dir", dataDir]);
