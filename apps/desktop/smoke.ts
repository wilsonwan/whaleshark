import { pageSmoke } from "./src/run-page-smoke.ts";
import { desktopSmoke } from "./src/desktop-smoke.ts";

process.exitCode = (await desktopSmoke()) || (await pageSmoke());
