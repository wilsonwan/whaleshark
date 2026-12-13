import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, test, expect } from "vite-plus/test";
import plugin from "./app-boundary.ts";

RuleTester.describe = describe;
RuleTester.it = test;
const filename = resolve("apps/web/src/sample.ts");
new RuleTester().run("app-boundary", plugin.rules["app-boundary"], {
  valid: [
    { filename, code: 'import type {Item} from "./local"' },
    { filename, code: 'import {item} from "@whaleshark/protocol"' },
  ],
  invalid: [
    'type Item = import("@whaleshark/server").Item',
    'import server = require("@whaleshark/server")',
    'import type {Item} from "../../desktop/src/item"',
    'import {item} from "@whaleshark/server"',
    'export * from "@whaleshark/server/item"',
    'export {item} from "../../desktop/src/item"',
    'import("@whaleshark/server")',
    "import(`../../desktop/src/item`)",
    'require("@whaleshark/desktop")',
  ]
    .map((code) => ({ filename, code, errors: [{ messageId: "boundary" }] }))
    .concat([
      {
        filename: resolve("packages/a/src/file.ts"),
        code: 'import type {Item} from "../../../apps/web/src/item"',
        errors: [{ messageId: "boundary" }],
      },
    ]),
});

test("lint from an app resolves files and manifests from the repository", () => {
  const result = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import {crossesBoundary} from "../../scripts/app-boundary.ts";
 import {resolve} from "node:path";
 const file=resolve("src/example.ts");
 console.log(crossesBoundary(file,"../../desktop/src/item"),crossesBoundary(file,"@whaleshark/server"));
 `,
    ],
    { cwd: resolve("apps/web"), encoding: "utf8" },
  );
  expect(result.trim()).toBe("true true");
});
