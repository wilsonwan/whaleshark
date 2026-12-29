import { operations } from "../apps/server/src/record/operations.ts";

Object.assign(operations.call, { slowMs: 0 });
await import("../apps/server/src/test-entry.ts");
