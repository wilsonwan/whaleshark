import { builtinModules } from "node:module";
import { defineConfig } from "vite-plus";

// The sandboxed preload can require no file of the app's own, so it is built alone, into one
// file. A build with both entries would split the code they share into a separate chunk.
export default defineConfig(({ mode }) => {
  const preload = mode === "preload";
  const entry: Record<string, string> = preload
    ? { preload: "src/preload.ts" }
    : { main: "src/main.ts" };
  return {
    build: {
      target: "es2023",
      emptyOutDir: !preload,
      lib: { entry, formats: ["cjs"], fileName: (_format, name) => name + ".cjs" },
      rolldownOptions: { external: ["electron", ...builtinModules, /^node:/] },
    },
  };
});
