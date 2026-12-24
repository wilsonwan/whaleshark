import { fileURLToPath } from "node:url";
import { type Plugin, runnerImport } from "vite-plus";

const root = fileURLToPath(new URL("..", import.meta.url));

/** The code of the desktop app also imports its styles, which nothing outside a browser reads. */
const withoutStyles: Plugin = {
  name: "without-styles",
  enforce: "pre",
  resolveId: (id) => (id.endsWith(".css") ? "\0no-styles" : undefined),
  load: (id) => (id === "\0no-styles" ? "" : undefined),
};

/** Runs a file of this folder that uses the code of the desktop app. */
export async function importAppCode<T>(file: string) {
  const { module } = await runnerImport<T>(`/tests/${file}`, {
    configFile: false,
    root,
    logLevel: "error",
    plugins: [withoutStyles],
  });
  return module;
}
