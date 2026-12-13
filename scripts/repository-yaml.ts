import { createRequire } from "node:module";

const desktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
export function yamlParser(resolve: (name: string) => string) {
  try {
    const builder = createRequire(resolve("electron-builder"));
    const utility = createRequire(builder.resolve("builder-util"));
    return (utility("js-yaml") as { load: (text: string) => unknown }).load;
  } catch {
    throw new Error(
      "Workspace, gate and workflow checks require js-yaml from the desktop app's electron-builder dependency through builder-util.",
    );
  }
}
export const load = yamlParser(desktop.resolve);
