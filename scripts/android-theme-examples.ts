import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { themeExamples } from "./android-colours.ts";

const output = process.argv[2];
if (!output) throw new Error("Expected a file for the theme examples");
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(themeExamples()));
