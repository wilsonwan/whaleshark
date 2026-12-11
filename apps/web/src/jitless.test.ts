import { expect, test, vi } from "vite-plus/test";

test("the protocol's schemas load and parse without generating code", async () => {
  const generated: unknown[] = [];
  // A content security policy without 'unsafe-eval' refuses `new Function`, and reports it.
  vi.stubGlobal(
    "Function",
    new Proxy(Function, {
      construct(_target, args) {
        generated.push(args);
        throw new EvalError("Code generation is not allowed");
      },
    }),
  );
  try {
    await import("./jitless");
    const { methods } = await import("@whaleshark/protocol");
    const result = { epoch: "e", seq: 1, reset: true, entities: [] };
    expect(methods["directory.subscribe"].result.parse(result)).toEqual(result);
  } finally {
    vi.unstubAllGlobals();
  }
  expect(generated).toEqual([]);
});
