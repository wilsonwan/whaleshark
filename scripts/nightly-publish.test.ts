import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { nightlyNotes } from "./nightly-notes.ts";
import { keptNightlies, publishNightly } from "./nightly-publish.ts";
import { GitHubStandIn } from "./nightly-stand-in.ts";
import { payload, signatureName, sumsName } from "./release-files.ts";
import { downloads } from "./release-manifest.ts";

const version = "0.0.1-nightly.20261222.2";
const previous = "0.0.1-nightly.20261222.1";
const [head, middle, older] = ["c", "b", "a"].map((letter) => letter.repeat(40));
const now = new Date("2026-12-22T12:00:00Z");
let folder: string;
let github: GitHubStandIn;
let lines: string[];

beforeEach(() => {
  folder = join(mkdtempSync(join(tmpdir(), "publish-")), "files");
  mkdirSync(folder);
  const line = (name: string) => `${createHash("sha256").update(name).digest("hex")}  ${name}\n`;
  const names = payload(version).map(({ name }) => name);
  for (const name of names) writeFileSync(join(folder, name), name);
  const sidecar = names.find((name) => name.endsWith(".sha256"))!;
  const apk = line(sidecar.replace(".sha256", ""));
  writeFileSync(join(folder, sidecar), apk);
  const digest = createHash("sha256").update(apk).digest("hex");
  writeFileSync(
    join(folder, sumsName),
    names.map((name) => (name === sidecar ? `${digest}  ${name}\n` : line(name))).join(""),
  );
  writeFileSync(join(folder, signatureName), "a signature");
  github = new GitHubStandIn(
    [
      { oid: head, title: "Newest" },
      { oid: middle, title: "Middle" },
      { oid: older, title: "Oldest" },
    ],
    () => now,
  );
  lines = [];
});
afterEach(() => rmSync(join(folder, ".."), { recursive: true, force: true }));

const publish = (name = version) =>
  publishNightly(folder, name, head, (line) => lines.push(line), github.run);
const named = (name: string) => JSON.stringify({ version: name });
const tags = () => github.releases.map(({ tag }) => tag);
function publishPrevious() {
  github.publish("v" + previous, older);
  github.point(previous);
}

test("the first nightly becomes a pre-release with eleven files, then the feed names it", () => {
  publish();
  expect(tags()).toEqual(["v" + version, "nightly-feed"]);
  const [nightly, feed] = github.releases;
  expect(nightly).toMatchObject({ draft: false, prerelease: true, latest: "false", commit: head });
  expect(nightly.assets).toHaveLength(11);
  expect(nightly.notes.startsWith(downloads(version))).toBe(true);
  expect(nightly.notes).toContain("This is the first nightly.");
  const linked = [...nightly.notes.matchAll(/releases\/download\/([^/]+)\/([^)]+)\)/g)];
  expect(linked.map(([, tag]) => tag)).toEqual(Array(3).fill(nightly.tag));
  expect(nightly.assets.map(({ name }) => name)).toEqual(
    expect.arrayContaining(linked.map(([, , name]) => name)),
  );
  expect(feed).toMatchObject({ draft: false, prerelease: true, latest: "false" });
  expect(JSON.parse(github.pointer!)).toEqual({ version });
  const steps = github.calls.map(([, area, action, tag]) => [area, action, tag].join(" "));
  const order = [
    "release create v",
    "release view v",
    "release edit v",
    "release create nightly-f",
  ];
  const found = order.map((step) => steps.findIndex((text) => text.startsWith(step)));
  expect(found).toEqual(found.toSorted((a, b) => a - b));
  expect(found).not.toContain(-1);
});

test("the next nightly replaces the pointer and leaves one file in the feed", () => {
  publishPrevious();
  publish();
  expect(JSON.parse(github.pointer!)).toEqual({ version });
  expect(github.releases.find(({ tag }) => tag === "nightly-feed")!.assets).toHaveLength(1);
  expect(tags()).toEqual(["v" + previous, "nightly-feed", "v" + version]);
});

test("a draft that lacks a file or holds a wrong one is never published", () => {
  publishPrevious();
  const changes = [
    () => github.releases.at(-1)!.assets.pop(),
    () => (github.releases.at(-1)!.assets[0].state = "starter"),
    () => (github.releases.at(-1)!.assets[0].size += 1),
    () => (github.releases.at(-1)!.assets[0].name = "other"),
    () => (github.releases.at(-1)!.commit = older),
    () => (github.releases.at(-1)!.prerelease = false),
  ];
  for (const change of changes) {
    github.outcome = (args) => {
      if (args[1] === "view") change();
      return undefined;
    };
    expect(() => publish()).toThrow("eleven files");
    expect(tags()).toEqual(["v" + previous, "nightly-feed"]);
  }
  expect(github.calls.some((call) => call.includes("edit"))).toBe(false);
});

test("whichever call fails, no release is left, the pointer stays and the next run succeeds", () => {
  publishPrevious();
  publish();
  const pruned = github.calls.findIndex((call) => call.includes("--cleanup-tag"));
  expect(pruned).toBe(-1);
  const count = github.calls.length;
  for (let failing = 0; failing < count; failing++)
    for (const outcome of ["refused", "cut off"] as const) {
      github.releases = [];
      github.tags.clear();
      publishPrevious();
      github.calls = [];
      github.outcome = () => (github.calls.length === failing + 1 ? outcome : undefined);
      let failure: unknown;
      try {
        publish();
      } catch (error) {
        failure = error;
      }
      const failed = failure !== undefined;
      const step = `${outcome}: ${github.calls[failing].join(" ")}`;
      expect(tags().includes("v" + version), step).toBe(!failed);
      expect(github.tags.has("v" + version), step).toBe(!failed);
      expect(github.pointer, step).toBeDefined();
      expect(JSON.parse(github.pointer!), step).toEqual({ version: failed ? previous : version });
      github.outcome = () => undefined;
      if (!failed) continue;
      publish();
      expect(JSON.parse(github.pointer!), step).toEqual({ version });
      const feed = github.releases.find(({ tag }) => tag === "nightly-feed")!;
      expect(feed.assets, step).toHaveLength(1);
    }
});

test("a nightly whose workflow files are no longer those of the default branch says so", () => {
  const words = "The files in .github/workflows differ";
  publishPrevious();
  github.otherWorkflows.add(head);
  expect(() => publish()).toThrow(
    new RegExp(`^Could not publish ${version}: gh failed with exit code 1: .*HTTP 404.* ${words}`),
  );
  github.otherWorkflows.clear();
  const failures = ["HTTP 404: Not Found", "HTTP 500"].map((reason) => {
    try {
      publishNightly(
        folder,
        version,
        head,
        () => {},
        (command, args, options) =>
          args[1] === "create"
            ? { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(reason) }
            : github.run(command, args, options),
      );
    } catch (error) {
      return (error as Error).message;
    }
    return "";
  });
  expect(failures).toEqual([expect.stringContaining("404"), expect.stringContaining("500")]);
  expect(failures.join()).not.toContain(words);
});

test("a failed clean-up is reported and done by the next run", () => {
  publishPrevious();
  github.outcome = (args) => (args[1] === "edit" || args[1] === "delete" ? "cut off" : undefined);
  expect(() => publish()).toThrow(`Could not publish ${version}`);
  expect(lines).toEqual([expect.stringContaining("::warning::")]);
  expect(github.tags.has("v" + version)).toBe(true);
  github.outcome = () => undefined;
  publish();
  expect(JSON.parse(github.pointer!)).toEqual({ version });
});

test("drafts and tags of failed nightlies are removed, and nothing else", () => {
  publishPrevious();
  github.publish("v0.0.1", older);
  github.publish("v0.0.2", older);
  github.tags.set("v0.0.1-nightly.20261221.9", older);
  github.tags.set("v0.0.1-beta", older);
  for (const tag of ["v" + version, "v0.0.2"]) {
    github.publish(tag, older);
    github.releases.at(-1)!.draft = true;
  }
  github.tags.delete("v" + version);
  publish();
  expect(tags().sort()).toEqual(
    ["nightly-feed", "v0.0.1", "v0.0.2", "v0.0.2", "v" + previous, "v" + version].sort(),
  );
  expect(github.tags.has("v0.0.1-nightly.20261221.9")).toBe(false);
  expect([...github.tags.keys()]).toEqual(expect.arrayContaining(["v0.0.1", "v0.0.1-beta"]));
});

test("a published nightly that the pointer never reached is removed by the next one", () => {
  const reached = "0.0.1-nightly.20261221.1";
  github.publish("v" + reached, older);
  github.point(reached);
  github.publish("v" + previous, middle);
  publish();
  expect(tags()).toEqual(["v" + reached, "nightly-feed", "v" + version]);
  expect(github.tags.has("v" + previous)).toBe(false);
  expect(github.releases.at(-1)!.notes).toContain(`Merged since ${reached}:`);
});

test("an unfinished feed is made again", () => {
  github.publish("nightly-feed", older);
  github.releases[0].draft = true;
  github.tags.clear();
  publish();
  expect(tags()).toEqual(["v" + version, "nightly-feed"]);
  expect(JSON.parse(github.pointer!)).toEqual({ version });
});

test("the pointer never moves to an older version, and a published version is never replaced", () => {
  github.publish("v" + version, older);
  expect(() => publish()).toThrow("is not newer than");
  github.releases = [];
  github.tags.clear();
  for (const newer of [version, "0.0.1-nightly.20261222.10", "0.0.2-nightly.20261201.1"]) {
    github.point(newer);
    expect(() => publish()).toThrow("is not newer than");
    expect(github.pointer).toBe(named(newer));
    github.releases = [];
    github.tags.clear();
  }
  github.point("0.0.1-nightly.20261222.10", "nightly-previous.json");
  expect(() => publish()).toThrow("is not newer than 0.0.1-nightly.20261222.10");
});

test("a pointer that names no nightly is replaced", () => {
  for (const text of ["", "[]", "null", '{"version":1}', '{"version":"0.0.1"}']) {
    github.releases = [];
    github.tags.clear();
    github.point(previous);
    github.releases[0].assets[0].text = text;
    publish();
    expect(JSON.parse(github.pointer!)).toEqual({ version });
  }
});

test("the newest thirty nightlies are kept, and stable releases and the feed always", () => {
  const old = Array.from(
    { length: 34 },
    (_, index) => `0.0.1-nightly.202611${String(30 - (index % 30)).padStart(2, "0")}.${index + 1}`,
  );
  github.publish("v0.0.1", older);
  for (const name of old) github.publish("v" + name, older);
  github.point("0.0.1-nightly.20261130.31");
  publish();
  const left = tags().filter((tag) => tag.includes("-nightly."));
  expect(left).toHaveLength(keptNightlies);
  const byDate = (tag: string) => tag.replace(/\.(\d)$/, ".0$1");
  const expected = ["v" + version, ...old.map((name) => "v" + name)]
    .sort((a, b) => (byDate(a) < byDate(b) ? 1 : -1))
    .slice(0, keptNightlies);
  expect(left.sort()).toEqual(expected.sort());
  expect([...github.tags.keys()].sort()).toEqual([...expected, "v0.0.1", "nightly-feed"].sort());
  expect(tags()).toEqual(expect.arrayContaining(["v0.0.1", "nightly-feed"]));
});

test("a nightly stays published when an old one cannot be deleted", () => {
  for (let day = 1; day <= keptNightlies; day++)
    github.publish(`v0.0.1-nightly.202611${String(day).padStart(2, "0")}.1`, older);
  github.outcome = (args) => (args.includes("--cleanup-tag") ? "refused" : undefined);
  publish();
  expect(lines.at(-1)).toContain(
    "::warning::Could not delete the old nightly 0.0.1-nightly.20261101.1",
  );
  expect(JSON.parse(github.pointer!)).toEqual({ version });
});

test("only a complete signed nightly of a full commit is published", () => {
  expect(() => publish("0.0.1")).toThrow("Only a nightly");
  expect(() => publishNightly(folder, version, "main", () => {}, github.run)).toThrow("commit");
  rmSync(join(folder, signatureName));
  expect(() => publish()).toThrow(signatureName);
  expect(github.calls).toEqual([]);
});

test("the notes list the pull requests since the previous nightly and name no account", () => {
  github.merges[0].title = "Thank @someone for [this](https://example.com) <b>`fix`</b>";
  publishPrevious();
  const notes = nightlyNotes(version, previous, head, github.run);
  expect(notes.startsWith(downloads(version))).toBe(true);
  const [, merged] = notes.split(`Merged since ${previous}:`);
  expect(merged.split("\n").filter((line) => line.startsWith("- "))).toEqual([
    "- [Thank @\u200bsomeone for \\[this\\](https://example.com) \\<b\\>\\`fix\\`\\</b\\>](https://github.com/wilsonwan/whaleshark/pull/3)",
    "- [Middle](https://github.com/wilsonwan/whaleshark/pull/2)",
  ]);
  expect(notes).not.toMatch(/@\w/);
  const unchanged = nightlyNotes(version, previous, older, github.run);
  expect(unchanged.startsWith(downloads(version))).toBe(true);
  expect(unchanged).toContain("No pull request");
});

test("a very long list of pull requests fits in a release", () => {
  const merges = Array.from({ length: 1000 }, (_, index) => ({
    oid: String(index).padStart(40, "0"),
    title: "x".repeat(250),
  }));
  github = new GitHubStandIn(merges, () => now);
  github.publish("v" + previous, merges.at(-1)!.oid);
  const notes = nightlyNotes(version, previous, merges[0].oid, github.run);
  const shown = notes.split("\n").filter((line) => line.startsWith("- [x")).length;
  expect(notes.length).toBeLessThan(125_000);
  expect(notes).toContain(`- And ${999 - shown} more.`);
});

test("the write job imports only built-ins and its local dependency closure", () => {
  const seen = new Set<string>();
  function inspect(name: string) {
    if (seen.has(name)) return;
    seen.add(name);
    const source = readFileSync(join("scripts", name), "utf8");
    expect(source).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
    for (const [, spec] of source.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
      if (spec.startsWith("node:")) continue;
      expect(spec).toBe("./" + basename(spec));
      inspect(basename(spec));
    }
  }
  inspect("publish-nightly.ts");
  expect([...seen].sort()).toEqual([
    "nightly-feed.ts",
    "nightly-notes.ts",
    "nightly-publish.ts",
    "nightly-releases.ts",
    "publish-nightly.ts",
    "release-command.ts",
    "release-files.ts",
    "release-manifest.ts",
  ]);
});
