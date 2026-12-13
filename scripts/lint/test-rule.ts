import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, test } from "vite-plus/test";
import plugin from "./index.ts";
RuleTester.describe = describe;
RuleTester.it = test;
export function run(
  name: keyof typeof plugin.rules,
  cases: { valid: string[]; invalid: string[] },
) {
  new RuleTester().run(name, plugin.rules[name], {
    valid: cases.valid.map((code) => ({ code, filename: "sample.test.ts" })),
    invalid: cases.invalid.map((code) => ({
      code,
      filename: "sample.test.ts",
      errors: [{ messageId: "violation" }],
    })),
  });
}
