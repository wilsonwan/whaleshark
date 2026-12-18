import { packageDesktop } from "./desktop-package.ts";

await packageDesktop(process.argv.slice(2));
