import { expect, test } from "vite-plus/test";
import { compareVersions, parseVersion } from "../apps/server/src/bundle/version.ts";
import { compareNightlies } from "./release-manifest.ts";
import { GitHubStandIn } from "./nightly-stand-in.ts";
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
  const nightlies = sorted.filter((version) => version.includes("nightly"));
  expect(nightlies.toReversed().sort(compareNightlies)).toEqual(nightlies);
  expect(compareNightlies(nightlies[0], nightlies[0])).toBe(0);
  expect(() => compareNightlies("0.0.1", nightlies[0])).toThrow("Expected a nightly version.");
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

test("the published releases and the pointer come from GitHub, and drafts do not count", () => {
  const commit = "a".repeat(40);
  const github = new GitHubStandIn([{ oid: commit, title: "Only" }], () => day);
  const read = () => readNextNightly("0.0.1", day, github.run);
  github.publish("v0.0.1", commit);
  github.releases[0].draft = true;
  github.publish("v0.0.1-nightly.20261222.1", commit);
  expect(read()).toBe("0.0.1-nightly.20261222.2");
  github.point("0.0.1-nightly.20261222.3");
  expect(read()).toBe("0.0.1-nightly.20261222.4");
  const malformed = () => ({
    status: 0,
    stdout: Buffer.from('[{"tagName":"v0.0.1"}]'),
    stderr: Buffer.alloc(0),
  });
  expect(() => readNextNightly("0.0.1", day, malformed)).toThrow("Malformed release history.");
});
