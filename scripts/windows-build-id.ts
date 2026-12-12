import { appendFileSync } from "node:fs";
import { windowsArtifact } from "./desktop-package.ts";

const { GITHUB_OUTPUT, GITHUB_SHA } = process.env;
if (!GITHUB_OUTPUT) throw Error("Expected GITHUB_OUTPUT");
const { build, name } = windowsArtifact(GITHUB_SHA);
appendFileSync(GITHUB_OUTPUT, `build=${build}\nname=${name}\n`);
