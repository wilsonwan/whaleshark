import { builtinModules } from "node:module";
import { defineConfig } from "vite-plus";

// The sandboxed preload can require no file of the app's own, so it is built alone, into one
// file. A build with both entries would split the code they share into a separate chunk.
export default defineConfig(({ mode }) => {
  const name = mode === "preload" || mode === "askpass" || mode === "page-smoke" ? mode : "main";
  const entry = { [name]: `src/${name}.ts` };
  return {
    build: {
      target: "es2023",
      emptyOutDir: name === "main",
      lib: { entry, formats: ["cjs"], fileName: (_format, name) => name + ".cjs" },
      rolldownOptions: { external: ["electron", ...builtinModules, /^node:/] },
    },
  };
});
