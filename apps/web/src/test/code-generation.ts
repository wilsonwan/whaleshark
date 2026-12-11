import { expect, vi } from "vite-plus/test";

/**
  Records every attempt to make code with `new Function`, and refuses it as a content security
  policy without 'unsafe-eval' does. Returns the attempts.
*/
export function refuseCodeGeneration(): unknown[] {
  const generated: unknown[] = [];
  vi.stubGlobal(
    "Function",
    new Proxy(Function, {
      construct(_target, args) {
        generated.push(args);
        throw new EvalError("Code generation is not allowed");
      },
    }),
  );
  return generated;
}

/** Builds the protocol's schemas, by loading the package, and parses a result with one. */
export async function buildAndParse() {
  const { methods } = await import("@whaleshark/protocol");
  const result = { epoch: "e", seq: 1, reset: true, entities: [] };
  expect(methods["directory.subscribe"].result.parse(result)).toEqual(result);
}
