import { importAppCode } from "./app-code.ts";

const partner = await importAppCode<typeof import("./android-settings-partner")>(
  "android-settings-partner.ts",
);
await partner.answerPhoneTest();
