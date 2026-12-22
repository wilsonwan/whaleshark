export default {
  valid: [
    "clean.cut(text, 200)",
    "clean.line(text)",
    'import { jsonBytes, maxContentBytes } from "./item-size.ts"',
    'import { cutString } from "./other.ts"',
    'text.replace(/\\p{Cc}/gu, "")',
    'text.replace(/\\s+/gu, " ")',
    "/\\p{Cc}/u.test(text)",
  ],
  invalid: [
    'import { cutString } from "./item-size.ts"',
    'import { jsonBytes, fitContent } from "./item-size.ts"',
    'import { keepEnd as end } from "../item-size.ts"',
    'import * as size from "./item-size.ts"',
    'import { quote } from "./log.ts"',
    'text.replace(/\\p{Cc}/gu, " ")',
    'cut(text).replaceAll(/(?!\\n)\\p{Cc}/gu, " ")',
  ],
};
