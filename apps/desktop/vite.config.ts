import { builtinModules } from "node:module";
import { defineConfig } from "vite-plus";

export default defineConfig({
  build: {
    target: "es2023",
    lib: {
      entry: { main: "src/main.ts", preload: "src/preload.ts" },
      formats: ["cjs"],
      fileName: (_format, name) => name + ".cjs",
    },
    rolldownOptions: { external: ["electron", ...builtinModules, /^node:/] },
  },
});
