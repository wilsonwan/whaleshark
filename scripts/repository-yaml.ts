import { createRequire } from "node:module";

const desktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const builder = createRequire(desktop.resolve("electron-builder"));
const utility = createRequire(builder.resolve("builder-util"));
export const { load } = utility("js-yaml") as { load: (text: string) => unknown };
