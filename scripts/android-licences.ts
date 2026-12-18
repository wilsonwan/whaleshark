import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { androidList, type Library } from "./android-licences-list.ts";

const [librariesPath, outPath, ...rest] = process.argv.slice(2);
try {
  if (!librariesPath || !outPath || rest.length > 0)
    throw new Error("Expected two arguments: <libraries-file> <out-file>");
  const libraries = JSON.parse(readFileSync(librariesPath, "utf8")) as Library[];
  const list = androidList(fileURLToPath(new URL("..", import.meta.url)), libraries);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(list));
} catch (error) {
  console.error(`The Android licence list failed: ${(error as Error).message}`);
  process.exitCode = 1;
}
