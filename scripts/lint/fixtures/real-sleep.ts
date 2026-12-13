export default {
  valid: [
    "sleep()",
    "delay(0)",
    "new Promise(r=>setTimeout(r,0))",
    "new Promise(r=>setTimeout(r))",
    "setTimeout(cb,30)",
    "new Promise(r=>setTimeout(cb,3))",
    "sleep(2);vi.useFakeTimers();vi.useRealTimers()",
    "import {setTimeout as wait} from 'node:timers/promises';wait(0)",
    "import {setTimeout as wait} from 'other';wait(5)",
  ],
  invalid: [
    "sleep(1)",
    "delay(ms)",
    "new Promise(r=>setTimeout(r,10))",
    "new Promise(r=>{setTimeout(()=>r(true),5)})",
    "import {setTimeout as wait} from 'node:timers/promises';wait(3)",
    "import * as t from 'node:timers/promises';t.setTimeout(2)",
    "import t from 'node:timers/promises';t.setTimeout(2)",
    "import {setTimeout} from 'node:timers/promises';setTimeout(3)",
  ],
};
