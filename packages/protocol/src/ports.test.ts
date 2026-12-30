import { expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { methodExamples } from "./examples.ts";
import { portMethods, sessionPortSchema } from "./ports.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";

test("old and attributed listener lists share their port and name limits", () => {
  const list = portMethods["ports.list"].result;
  for (const example of methodExamples["ports.list"].result)
    expect(list.parse(example)).toEqual(example);
  const port = { port: 4321, source: "terminal", terminal: "t-2", stopToken: "opaque" };
  expect(sessionPortSchema.parse({ ...port, program: "🐋".repeat(64) }).terminal).toBe("t-2");
  expect(list.safeParse({ ports: Array(51).fill(port) }).success).toBe(false);
  for (const fields of [
    { port: 0 },
    { port: 65536 },
    { source: "folder" },
    { source: null },
    { program: "x".repeat(65) },
    { terminal: "two words" },
    { terminal: "t".repeat(65) },
    { stopToken: "" },
    { stopToken: "x".repeat(201) },
    { stopToken: 21 },
  ])
    expect(sessionPortSchema.safeParse({ ...port, ...fields }).success).toBe(false);
});

test("Stop accepts only the session and the issued listener identifier", () => {
  const { params, result } = portMethods["ports.stop"];
  const request = { session: "s", stopToken: "opaque" };
  expect(params.parse(request)).toEqual(request);
  expect(result.parse({})).toEqual({});
  for (const invalid of [
    { session: "s", port: 4321 },
    { ...request, pid: 1 },
    { ...request, port: 4321 },
    { ...request, stopToken: "" },
    { ...request, stopToken: "t".repeat(201) },
    { ...request, session: "" },
  ])
    expect(params.safeParse(invalid).success).toBe(false);
});

test("discovery is an optional boolean independent of forwarding", () => {
  const settings = entityKinds.settings.data;
  const old = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };
  expect(settings.parse(old)).toEqual(old);
  for (const discoverSessionPorts of [true, false, "off", null, 0]) {
    const change = { discoverSessionPorts };
    const valid = typeof discoverSessionPorts === "boolean";
    expect(settingsUpdateParamsSchema.safeParse(change).success).toBe(valid);
    expect(settings.safeParse({ ...old, ...change, allowPortForwardStreams: false }).success).toBe(
      valid,
    );
  }
});
