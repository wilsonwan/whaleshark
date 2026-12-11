import { defineConfig } from "vite-plus";

// Tests named *.dom.test.ts(x) need a DOM and run under jsdom. All others run in Node.
const domTests = "apps/*/src/**/*.dom.test.{ts,tsx}";

export default defineConfig({
  fmt: { ignorePatterns: ["apps/android/**"] },
  lint: {
    ignorePatterns: ["apps/android/**"],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: [
            "scripts/**/*.test.ts",
            "apps/*/src/**/*.test.{ts,tsx}",
            "packages/*/src/**/*.test.ts",
            "tests/**/*.test.ts",
          ],
          exclude: [domTests],
        },
      },
      {
        test: {
          name: "dom",
          include: [domTests],
          environment: "jsdom",
          setupFiles: ["apps/web/src/test/dom-setup.ts"],
        },
      },
    ],
  },
});
