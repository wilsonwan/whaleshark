import { expect, test } from "vite-plus/test";
import { voiceEnvironment } from "./voice-engine.ts";

test("the runtime's folder comes first in the loader's path, before any the server has", () => {
  const env = { HOME: "/home/a" };
  expect(voiceEnvironment(env, undefined)).toBe(env);
  expect(voiceEnvironment(env, "/data/models")).toEqual({
    HOME: "/home/a",
    LD_LIBRARY_PATH: "/data/models",
  });
  expect(voiceEnvironment({ LD_LIBRARY_PATH: "/opt/lib" }, "/data/models")).toEqual({
    LD_LIBRARY_PATH: "/data/models:/opt/lib",
  });
});
