import { nightlyVariable } from "../../scripts/release-version.ts";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";
import { licenceList } from "../../scripts/licences/vite-plugin.ts";
import { withheldGrammars } from "../../scripts/licences/withheld-grammars.ts";
import { fontStyles, loadFontRanges } from "./font-styles.ts";

const productionPolicy =
  "default-src 'none'; frame-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src blob: 'self'; worker-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";
export default defineConfig({
  base: "./",
  define: {
    "import.meta.env.VITE_NIGHTLY_VERSION": JSON.stringify(process.env[nightlyVariable] ?? ""),
  },
  build: {
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        assetFileNames({ names }) {
          if (names.includes("pdf.worker.min.mjs")) return "assets/[name]-[hash].js";
          // PDF.js imports the fallback modules by their exact filenames.
          if (names.some((name) => name.endsWith("_nowasm_fallback.js")))
            return "assets/[name][extname]";
          return "assets/[name]-[hash].[ext]";
        },
      },
    },
    // Browsers with native light-dark(), so the build keeps it instead of lowering it.
    cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"],
  },
  plugins: [
    react(),
    { name: "variable-fonts", enforce: "pre", load: loadFontRanges, transform: fontStyles },
    tailwind(),
    withheldGrammars(),
    licenceList(),
    {
      // Every browser engine the app runs in reads WOFF2, so the two older copies of each font stay out.
      name: "formula-fonts",
      enforce: "pre",
      transform(code, id) {
        if (id.split("?")[0].endsWith("/katex/dist/katex.css"))
          return code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, "");
      },
    },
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
    {
      name: "colours-before-paint",
      apply: "build",
      transformIndexHtml: (html) =>
        html.replace('<script type="module"', '<script type="module" blocking="render"'),
    },
  ],
  worker: {
    format: "es",
    rollupOptions: {
      output: {
        // A service worker reaches only pages beside or below it, so this one stands beside the page.
        entryFileNames: ({ facadeModuleId }) =>
          facadeModuleId?.endsWith("/src/media/worker.ts")
            ? "media-worker-[hash].js"
            : "assets/[name]-[hash].js",
      },
    },
    plugins: () => [withheldGrammars()],
  },
  server: {
    host: "127.0.0.1",
    headers: {
      "Service-Worker-Allowed": "/",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src blob: 'self'; worker-src 'self'; connect-src 'self' ws://127.0.0.1:*; base-uri 'none'",
    },
  },
});
