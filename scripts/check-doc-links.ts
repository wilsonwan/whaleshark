import { brokenRepositoryLinks } from "./doc-links.ts";

const broken = brokenRepositoryLinks();
for (const line of broken) console.error(line);
if (broken.length > 0) process.exitCode = 1;
