import type { LicenceList } from "./list";

function notGenerated(): LicenceList {
  throw new Error("scripts/licences/vite-plugin.ts generates this module");
}

export const licences: LicenceList = notGenerated();
