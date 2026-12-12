import { appendFileSync } from "node:fs";
import { checkEvent } from "./release-event.ts";

const version = checkEvent(process.env);
if (!process.env.GITHUB_OUTPUT) throw new Error("Missing GITHUB_OUTPUT.");
appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
