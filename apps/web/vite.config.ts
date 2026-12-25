import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";
import { licenceList } from "../../scripts/licences/vite-plugin.ts";
import { withheldGrammars } from "../../scripts/licences/withheld-grammars.ts";

const productionPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src blob:; font-src 'self'; base-uri 'none'; form-action 'none'";
export default defineConfig({
  base: "./",
  build: {
    assetsInlineLimit: 0,
    // Browsers with native light-dark(), so the build keeps it instead of lowering it.
    cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"],
  },
  plugins: [
    react(),
    tailwind(),
    withheldGrammars(),
    licenceList(),
    {
      name: "production-csp",
      apply: "build",
      transformIndexHtml() {
        return [
          {
            tag: "meta",
            attrs: { "http-equiv": "Content-Security-Policy", content: productionPolicy },
            injectTo: "head-prepend",
          },
        ];
      },
    },
  ],
  worker: { format: "es", plugins: () => [withheldGrammars()] },
  server: {
    host: "127.0.0.1",
    headers: {
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src blob:; connect-src 'self' ws://127.0.0.1:*; base-uri 'none'",
    },
  },
});
