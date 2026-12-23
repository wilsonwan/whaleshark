import { fileURLToPath } from "node:url";
import { runnerImport } from "vite-plus";

const root = fileURLToPath(new URL("..", import.meta.url));
const { module } = await runnerImport<typeof import("./android-settings-partner")>(
  "/tests/android-settings-partner.ts",
  { configFile: false, root, logLevel: "error" },
);
await module.answerPhoneTest();
