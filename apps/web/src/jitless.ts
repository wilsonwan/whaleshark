/*
  The protocol package's schemas run on zod. Unless told not to, zod builds a fast path for
  objects with `new Function`, and even its probe for whether that is allowed is a violation of
  the app's content security policy, which allows no code made at run time. Zod keeps its global
  configuration in `globalThis.__zod_globalConfig`: it uses the object it finds there when it
  loads, or makes one. This sets `jitless` on that same object, making it only when it is
  missing, so it holds whether zod has loaded yet or not, as long as it comes before the first
  schema is built. main.tsx imports this module before anything else.

  The global is not in zod's type declarations. Zod is pinned to an exact version, and the smoke
  check fails on the policy violation if this stops working.
*/
const holder = globalThis as { __zod_globalConfig?: Record<string, unknown> };
holder.__zod_globalConfig ??= {};
holder.__zod_globalConfig.jitless = true;

export {};
