import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite-plus";

const checkout = fileURLToPath(new URL("../..", import.meta.url));
const dataModule = normalizePath(
  fileURLToPath(new URL("../../apps/web/src/licences/data.ts", import.meta.url)),
);

/**
 * Fills the web app's licence list in when the module is loaded: in a build, or in the dev server
 * when the page is opened. The list comes from builds of its own, which get an empty one.
 */
export function licenceList(): Plugin {
  let scanning = false;
  let filled = false;
  return {
    name: "licence-list",
    async configResolved({ plugins }) {
      const { scanName } = await import("./shipped.ts");
      scanning = plugins.some((plugin) => plugin.name === scanName);
    },
    async load(id) {
      if (id.split("?")[0] !== dataModule) return undefined;
      if (scanning) return "export const licences = undefined;";
      const { desktopList } = await import("./desktop.ts");
      filled = true;
      return `export const licences = ${JSON.stringify(await desktopList(checkout))};`;
    },
    generateBundle() {
      if (!filled && !scanning) this.error("The web build holds no licence list");
    },
  };
}
