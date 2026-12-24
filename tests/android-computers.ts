import { importAppCode } from "./app-code.ts";

const partner = await importAppCode<typeof import("./android-computers-partner")>(
  "android-computers-partner.ts",
);
await partner.answerPhoneTest();
