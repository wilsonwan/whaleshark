import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { folderIconsKotlin } from "./android-icons-convert.ts";

const outPath = process.argv[2];
if (!outPath || process.argv.length > 3) throw new Error("Expected one argument: <out-file>");
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, folderIconsKotlin());
