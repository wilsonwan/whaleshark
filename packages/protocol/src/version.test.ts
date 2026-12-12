import { describe, expect, test } from "vite-plus/test";
import {
  compatible,
  featuresInUse,
  protocolMajor,
  serverFeatures,
  supportedFeatures,
} from "./version.ts";

describe("compatibility", () => {
  test("the protocol major version is 1, and a client announces dictation", () => {
    expect(protocolMajor).toBe(1);
    expect(supportedFeatures).toEqual(["dictation"]);
  });

  test("dictation is in use between a client and a server of this version", () => {
    expect(
      featuresInUse({ features: [...supportedFeatures] }, { features: [...serverFeatures] }),
    ).toEqual(["dictation"]);
  });

  test("a server announces dictation", () => {
    expect(serverFeatures).toEqual(["dictation", "portForwardStreams"]);
  });

  test("equal majors can talk, whatever else differs", () => {
    expect(compatible({ protocol: 1 }, { protocol: 1 })).toBe(true);
    expect(compatible({ protocol: 7 }, { protocol: 7 })).toBe(true);
  });

  test("different majors cannot, in both directions", () => {
    expect(compatible({ protocol: 1 }, { protocol: 2 })).toBe(false);
    expect(compatible({ protocol: 2 }, { protocol: 1 })).toBe(false);
    expect(compatible({ protocol: 1 }, { protocol: 0 })).toBe(false);
  });

  test("the flags in use are those both sides announced", () => {
    expect(featuresInUse({ features: ["a", "b", "c"] }, { features: ["c", "a", "d"] })).toEqual([
      "a",
      "c",
    ]);
    expect(featuresInUse({ features: [] }, { features: ["a"] })).toEqual([]);
    expect(featuresInUse({ features: ["a", "a"] }, { features: ["a"] })).toEqual(["a"]);
  });

  test("flags only the other side announced, such as unknown ones, are ignored", () => {
    expect(
      featuresInUse({ features: [...supportedFeatures] }, { features: ["from.the.future"] }),
    ).toEqual([]);
  });
});
