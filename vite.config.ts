import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: {},
  lint: { options: { typeAware: true, typeCheck: true } },
  test: { include: ["scripts/**/*.test.ts", "apps/*/src/**/*.test.{ts,tsx}"] },
});
