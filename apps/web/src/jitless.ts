/*
  The protocol package's schemas run on zod. Unless told not to, zod builds a fast path for
  objects with `new Function`, and even its probe for whether that is allowed is a violation of
  the app's content security policy, which allows no code made at run time. Zod reads its global
  configuration from `globalThis.__zod_globalConfig` when it loads, so this sets `jitless` there
  first. main.tsx imports this module before anything else.
*/
const holder = globalThis as { __zod_globalConfig?: Record<string, unknown> };
holder.__zod_globalConfig = { ...holder.__zod_globalConfig, jitless: true };

export {};
