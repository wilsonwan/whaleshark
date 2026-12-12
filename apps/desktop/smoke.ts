import { desktopSmoke } from "./src/desktop-smoke.ts";

process.exitCode = await desktopSmoke();
