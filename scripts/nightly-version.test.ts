import { expect, test } from "vite-plus/test";
import { compareVersions, parseVersion } from "../apps/server/src/bundle/version.ts";
import { nextNightly, readNextNightly } from "./nightly-version.ts";

const day = new Date("2026-12-22T00:00:00Z");
const next = (repository: string, ...tags: string[]) => nextNightly(repository, tags, day);

test("stable and nightly versions sort by SemVer, a nightly before the stable release of its base", () => {
  const sorted = [
    "0.0.1-nightly.20261222.1",
    "0.0.1-nightly.20261222.2",
    "0.0.1-nightly.20261222.10",
    "0.0.1-nightly.20261223.1",
    "0.0.1",
    "0.0.2-nightly.20261222.1",
    "0.0.2",
    "0.0.10-nightly.20261222.1",
    "0.1.0-nightly.20261222.1",
  ];
  const order = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!);
  expect(sorted.toReversed().sort(order)).toEqual(sorted);
  for (const [index, version] of sorted.entries())
    if (index) expect(order(sorted[index - 1], version)).toBeLessThan(0);
});

test("the base is the repository's version until a stable release reaches it", () => {
  expect(next("0.0.1")).toBe("0.0.1-nightly.20261222.1");
  expect(next("0.0.3", "v0.0.2", "v0.0.1")).toBe("0.0.3-nightly.20261222.1");
  expect(next("0.0.1", "v0.0.1")).toBe("0.0.2-nightly.20261222.1");
  expect(next("0.0.1", "v0.0.9", "v0.0.10", "v0.0.2")).toBe("0.0.11-nightly.20261222.1");
  expect(() => next("0.0.1", "v0.0.999")).toThrow("Invalid release version");
});

test("tags that are not a published version are ignored", () => {
  expect(next("0.0.1", "nightly-feed", "0.0.1", "v0.0.1-beta", "v9.9", "vv0.0.1")).toBe(
    "0.0.1-nightly.20261222.1",
  );
});

test("the counter rises for each nightly of one UTC date, whatever its base", () => {
  expect(next("0.0.1", "v0.0.1-nightly.20261222.1")).toBe("0.0.1-nightly.20261222.2");
  expect(next("0.0.1", "v0.0.1-nightly.20261222.9", "v0.0.1-nightly.20261222.10")).toBe(
    "0.0.1-nightly.20261222.11",
  );
  expect(next("0.0.1", "v0.0.1-nightly.20261221.7")).toBe("0.0.1-nightly.20261222.1");
  expect(next("0.0.1", "v0.0.1", "v0.0.1-nightly.20261222.4")).toBe("0.0.2-nightly.20261222.5");
  expect(nextNightly("0.0.1", [], new Date("2026-12-22T23:30:00-02:00"))).toBe(
    "0.0.1-nightly.20261223.1",
  );
});

test("the hundredth nightly of one date is refused", () => {
  expect(next("0.0.1", "v0.0.1-nightly.20261222.98")).toBe("0.0.1-nightly.20261222.99");
  expect(() => next("0.0.1", "v0.0.1-nightly.20261222.99")).toThrow("already 99 nightly builds");
});

test("a version that is not newer than every published nightly is refused", () => {
  for (const published of ["0.0.1-nightly.20261223.1", "0.0.2-nightly.20261221.1"])
    expect(() => next("0.0.1", "v" + published)).toThrow(
      `is not newer than the published nightly ${published}`,
    );
  expect(() => next("0.0.2", "v0.0.1-nightly.20261223.1")).toThrow("is not newer");
});

test("the published releases come from GitHub, and drafts do not count", () => {
  const read = (releases: unknown) =>
    readNextNightly("0.0.1", day, (command, args) => {
      expect([command, args[0], args[1]]).toEqual(["gh", "release", "list"]);
      return {
        status: 0,
        stdout: Buffer.from(JSON.stringify(releases)),
        stderr: Buffer.alloc(0),
      };
    });
  expect(
    read([
      { tagName: "v0.0.1", isDraft: true },
      { tagName: "v0.0.1-nightly.20261222.1", isDraft: false },
      { tagName: "nightly-feed", isDraft: false },
    ]),
  ).toBe("0.0.1-nightly.20261222.2");
  expect(() => read([{ tagName: "v0.0.1" }])).toThrow("Malformed release history.");
});
