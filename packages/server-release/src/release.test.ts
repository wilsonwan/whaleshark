import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import {
  programDir,
  maxReleaseFileBytes,
  maxReleaseListBytes,
  parseLaterServerRelease,
  parseServerRelease,
  serverReleaseFileName,
  serverReleaseUrl,
} from "./release.ts";

const hash = "a".repeat(64);

function release(version = "0.0.1+abc", overrides: Record<string, unknown> = {}) {
  return {
    version,
    files: {
      "linux-x64": { name: serverReleaseFileName(version, "x64"), size: 123, sha256: hash },
      "linux-arm64": { name: serverReleaseFileName(version, "arm64"), size: 456, sha256: hash },
      ...overrides,
    },
  };
}

const text = (value: unknown) => JSON.stringify(value);

test("the release file is at most 160 MiB, and the list at most 4 KiB", () => {
  expect(maxReleaseFileBytes).toBe(160 * 1024 * 1024);
  expect(maxReleaseListBytes).toBe(4096);
});

test("the file name holds the version with its + and the CPU", () => {
  expect(serverReleaseFileName("0.0.1+abc", "x64")).toBe(
    "whaleshark-server-0.0.1+abc-linux-x64.tar.gz",
  );
  expect(serverReleaseFileName("1.2.3", "arm64")).toBe(
    "whaleshark-server-1.2.3-linux-arm64.tar.gz",
  );
});

describe("the release list", () => {
  test("a list of both files parses", () => {
    expect(parseServerRelease(text(release()))).toEqual(release());
  });

  test("a list padded to exactly 4 KiB parses, and one byte more is refused before parsing", () => {
    const base = text(release());
    const padded = base + " ".repeat(maxReleaseListBytes - Buffer.byteLength(base));
    expect(Buffer.byteLength(padded)).toBe(maxReleaseListBytes);
    expect(parseServerRelease(padded)).toEqual(release());
    expect(() => parseServerRelease(`${padded} `)).toThrow("larger than 4096 bytes");
    expect(() => parseServerRelease(`${padded}x`)).toThrow("larger than 4096 bytes");
  });

  test("text that is not JSON is refused without being shown", () => {
    expect(() => parseServerRelease("secret{")).toThrow(/^The release list is not valid JSON$/);
  });

  test.each([
    ["no version", { files: release().files }, "version is not a string"],
    ["a version that is not one", release("one"), "is not a version"],
    ["files that are not an object", { version: "0.0.1", files: [] }, "files is not an object"],
  ])("%s is refused", (_, value, message) => {
    expect(() => parseServerRelease(text(value))).toThrow(message);
  });

  test.each([
    ["a missing x64", { files: { "linux-arm64": release().files["linux-arm64"] } }],
    ["a missing arm64", { files: { "linux-x64": release().files["linux-x64"] } }],
    ["another key", { files: { ...release().files, "linux-ia32": release().files["linux-x64"] } }],
  ])("%s is refused: the keys are exactly linux-x64 and linux-arm64", (_, overrides) => {
    expect(() => parseServerRelease(text({ ...release(), ...overrides }))).toThrow(
      "not exactly linux-arm64 and linux-x64",
    );
  });

  test("a later release's list may hold more platforms and fields, which are left out", () => {
    const { files } = release();
    const later = {
      ...release("0.0.1+abc", {
        "linux-x64": { ...files["linux-x64"], note: 1 },
        "darwin-arm64": "unknown",
      }),
      notes: [],
    };
    expect(parseLaterServerRelease(text(later))).toEqual(release());
    expect(() => parseServerRelease(text(later))).toThrow("not exactly");
  });

  test.each([
    ["a missing platform", { "linux-arm64": undefined }, "linux-arm64 is not an object"],
    ["a bad size", { "linux-x64": { ...release().files["linux-x64"], size: 0 } }, "The size of"],
    ["a wrong name", { "linux-x64": release().files["linux-arm64"] }, "is not named"],
  ])("a later release's list is refused for %s", (_, overrides, message) => {
    const value = text(release("0.0.1+abc", overrides));
    expect(() => parseLaterServerRelease(value)).toThrow(message);
  });

  test.each([
    "whaleshark-server-0.0.2+abc-linux-x64.tar.gz",
    "whaleshark-server-0.0.1+abc-linux-arm64.tar.gz",
    "whaleshark-server-0.0.1%2Babc-linux-x64.tar.gz",
    "../whaleshark-server-0.0.1+abc-linux-x64.tar.gz",
  ])("the name %s for linux-x64 is refused", (name) => {
    const value = release("0.0.1+abc", {
      "linux-x64": { name, size: 1, sha256: hash },
    });
    const error = (() => {
      try {
        parseServerRelease(text(value));
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error?.message).toBe(
      "The release file for linux-x64 is not named whaleshark-server-0.0.1+abc-linux-x64.tar.gz",
    );
  });

  test.each([
    [1, true],
    [maxReleaseFileBytes, true],
    [0, false],
    [maxReleaseFileBytes + 1, false],
    [1.5, false],
    ["123", false],
  ])("the size %j passes: %s", (size, passes) => {
    const name = serverReleaseFileName("0.0.1+abc", "arm64");
    const value = text(release("0.0.1+abc", { "linux-arm64": { name, size, sha256: hash } }));
    if (passes) expect(parseServerRelease(value).files["linux-arm64"].size).toBe(size);
    else expect(() => parseServerRelease(value)).toThrow("not a whole number of bytes from 1 to");
  });

  test.each(["A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64), 7])(
    "the SHA-256 %j is refused",
    (sha256) => {
      const name = serverReleaseFileName("0.0.1+abc", "x64");
      const value = text(release("0.0.1+abc", { "linux-x64": { name, size: 1, sha256 } }));
      expect(() => parseServerRelease(value)).toThrow("not 64 lowercase hex digits");
    },
  );
});

describe("the download address", () => {
  test("is the release of the version's tag, with + encoded in the tag and the name", () => {
    expect(serverReleaseUrl("0.0.1+0123456789ab", "x64")).toBe(
      "https://github.com/wilsonwan/whaleshark/releases/download/v0.0.1%2B0123456789ab/whaleshark-server-0.0.1%2B0123456789ab-linux-x64.tar.gz",
    );
    expect(serverReleaseUrl("1.2.3-rc.1", "arm64")).toBe(
      "https://github.com/wilsonwan/whaleshark/releases/download/v1.2.3-rc.1/whaleshark-server-1.2.3-rc.1-linux-arm64.tar.gz",
    );
  });

  test.each(["", "1.2", "1.2.3/../x", "1.2.3+a b", "1.2.3?x", `1.2.3+${"a".repeat(60)}`])(
    "refuses the version %j",
    (version) => {
      expect(() => serverReleaseUrl(version, "x64")).toThrow("The version");
    },
  );
});
describe("programDir", () => {
  test("follows an absolute XDG_DATA_HOME and otherwise the home folder", () => {
    const root = "/test";
    const context = {
      home: join(root, "home"),
      env: { XDG_DATA_HOME: join(root, "share") } as Record<string, string>,
    };
    expect(programDir(context)).toBe(join(root, "share", "whaleshark", "server"));
    context.env.XDG_DATA_HOME = "relative/share";
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
    context.env.XDG_DATA_HOME = "";
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
    delete context.env.XDG_DATA_HOME;
    expect(programDir(context)).toBe(join(root, "home", ".local", "share", "whaleshark", "server"));
  });
});
