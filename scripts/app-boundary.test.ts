import { resolve } from "node:path";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, test } from "vite-plus/test";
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
