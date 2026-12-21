import { appendFileSync } from "node:fs";
import { checkEvent } from "./release-event.ts";
import { releaseKind } from "./release-manifest.ts";

const version = checkEvent(process.env);
if (!process.env.GITHUB_OUTPUT) throw new Error("Missing GITHUB_OUTPUT.");
const nightly = releaseKind(version) === "nightly" ? version : "";
appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nnightly=${nightly}\n`);
