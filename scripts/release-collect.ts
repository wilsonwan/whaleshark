import { collectFiles } from "./release-files.ts";

const [, , source, folder, version] = process.argv;
if (!source || !folder || !version || process.argv.length !== 5)
  throw new Error("Expected source, folder and version.");
collectFiles(source, folder, version);
