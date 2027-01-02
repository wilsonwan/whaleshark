import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { omittedParts, tailscaleParts, wayFileName } from "./guest-way-build.ts";
import { platformsToBuild, runWay } from "./guest-way-command.ts";
import { isolatedArgs } from "./guest-way-isolation.ts";
import { licenceName } from "./guest-way-licences.ts";
import { wayNews, type Ask } from "./guest-way-news.ts";
import {
  hostPlatform,
  parseGoToolchain,
  readGoToolchain,
  wayPlatforms,
} from "./guest-way-toolchain.ts";
import { goModuleEntries, readGoModules } from "./licences/go-modules.ts";
import { finishEntries } from "./licences/entries.ts";
import { payload } from "./release-manifest.ts";

const file = (part: string) => `feature_${part}_disabled.go`;

test("everything of Tailscale that the program does not need is left out, above all its logs", () => {
  const files = [...tailscaleParts, "logtail", "ssh", "somethingnew"].map(file);
  const others = [file("ssh").replace("disabled", "enabled"), "buildfeatures.go"];
  expect(omittedParts([...files, ...others])).toEqual([
    "ts_omit_logtail",
    "ts_omit_ssh",
    "ts_omit_somethingnew",
  ]);
  expect(() => omittedParts(files.filter((name) => name !== file("logtail")))).toThrow("its logs");
  expect(() => omittedParts(files.filter((name) => name !== file("acme")))).toThrow("acme");
});

test("the pinned Go comes from the Go project alone, with a digest for each processor", () => {
  const pinned = readGoToolchain();
  const changed = (change: (copy: typeof pinned) => void) => () => {
    const copy = structuredClone(pinned);
    change(copy);
    return parseGoToolchain(JSON.stringify(copy));
  };
  expect(changed(() => {})()).toEqual(pinned);
  expect(changed((copy) => (copy.version = "1.28"))).toThrow("version");
  expect(changed((copy) => (copy.version = "1.27.4"))).toThrow("another address");
  expect(changed((copy) => (copy.platforms["linux-x64"].url += "?x"))).toThrow("another address");
  expect(changed((copy) => (copy.platforms["linux-arm64"].sha256 = "1"))).toThrow("SHA-256");
});

test("a release holds the program for each processor under the name it is built with", () => {
  const names = payload("1.2.3").flatMap(({ group, name }) => (group === "way" ? [name] : []));
  expect(names).toEqual(wayPlatforms.map((platform) => wayFileName("1.2.3", platform)).toSorted());
});

test("the program is built and tested on Linux alone", () => {
  expect(hostPlatform("linux", "arm64")).toBe("linux-arm64");
  expect(() => hostPlatform("win32", "x64")).toThrow("Linux only");
});

test("the tests get their words as they are, in a network without a way out", () => {
  const args = isolatedArgs(["/tests", "-test.run=a b;c"], 1000, 1001);
  expect(args.slice(0, 2)).toEqual(["-rn", "--"]);
  expect(args.slice(-4)).toEqual(["1000", "1001", "/tests", "-test.run=a b;c"]);
});

test.each([
  ["Apache License\n   Version 2.0, January 2004", "Apache-2.0"],
  ["Permission is hereby granted,\nfree of charge, to any person", "MIT"],
  ["Permission to use, copy, modify, and distribute this software", "ISC"],
  ["Redistribution and use in source and binary forms", "BSD-2-Clause"],
  [
    "Redistribution and use in source\nand binary forms. Neither the name of the holder",
    "BSD-3-Clause",
  ],
])("a licence is known by its text %#", (text, name) => {
  expect(licenceName(text)).toBe(name);
});

test("an unknown licence stops the list", () => {
  expect(() => licenceName("All rights reserved")).toThrow("No licence is known");
});

test("the licences of the program are complete, and those of Go and Tailscale are among them", () => {
  const entries = finishEntries(goModuleEntries());
  const names = entries.map(({ name }) => name);
  expect(names).toEqual(expect.arrayContaining(["Go", "tailscale.com", "gvisor.dev/gvisor"]));
  for (const entry of entries)
    expect(entry).toMatchObject({
      places: ["Server"],
      downloaded: true,
      version: expect.stringMatching(/^\d/) as string,
    });
  expect(readGoModules().find(({ name }) => name === "Go")?.version).toBe(
    readGoToolchain().version,
  );
});

const modules = [
  { name: "Go", version: "1.27.5", licence: "", text: "" },
  { name: "tailscale.com", version: "1.106.8", licence: "", text: "" },
];
const now = Date.parse("2026-12-24T12:00:00Z");
const before = "2026-12-01T00:00:00Z";
const yesterday = "2026-12-23T00:00:00Z";
const answers =
  (change: {
    go?: string[];
    tailscale?: Record<string, string>;
    notices?: { vulns?: { id: string }[] }[];
  }): Ask =>
  async (url, body) => {
    if (url.startsWith("https://go.dev/"))
      return (change.go ?? ["1.27.5", "1.26.12"]).map((version) => ({ version: `go${version}` }));
    if (url.startsWith("https://proxy.golang.org/")) {
      const times = change.tailscale ?? { "1.106.8": before };
      const version = /v([\d.]+)\.info$/.exec(url)?.[1];
      if (version) return { Time: times[version] };
      return [...Object.keys(times).map((each) => `v${each}`), "v1.999.0-pre", ""].join("\n");
    }
    expect(body).toMatchObject({ queries: [{ package: { name: "stdlib" } }, {}] });
    return { results: change.notices ?? [{}, {}] };
  };

test.each<[string, Parameters<typeof answers>[0], string[]]>([
  ["nothing newer", {}, []],
  ["a newer line of Go", { go: ["1.28.0", "1.27.5"] }, []],
  ["a repair of Go", { go: ["1.28.1", "1.27.10"] }, ["Go 1.27.10 repairs 1.27.5."]],
  [
    "a line of Go without repairs",
    { go: ["1.29.0", "1.28.3"] },
    ["Go 1.27 gets no repairs any more. The supported ones are 1.29.0, 1.28.3."],
  ],
  [
    "a newer Tailscale",
    { tailscale: { "1.106.9": before, "1.106.10": before } },
    ["Tailscale 1.106.10 is newer than 1.106.8."],
  ],
  ["one of today", { tailscale: { "1.108.0": yesterday } }, []],
  [
    "one that a newer one hides",
    { tailscale: { "1.106.9": before, "1.108.0": yesterday } },
    ["Tailscale 1.106.9 is newer than 1.106.8."],
  ],
  ["an older Tailscale", { tailscale: { "1.98.9": before } }, []],
  [
    "notices",
    { notices: [{}, { vulns: [{ id: "GO-1" }, { id: "GO-2" }] }] },
    ["tailscale.com 1.106.8 has notices on https://pkg.go.dev/vuln/: GO-1, GO-2"],
  ],
])("the look for news finds %s", async (_, change, news) => {
  expect(await wayNews(modules, answers(change), now)).toEqual(news);
});

test("the look for news fails when an answer is missing", async () => {
  await expect(wayNews(modules, answers({ notices: [{}] }), now)).rejects.toThrow("Not every");
  await expect(wayNews(modules.slice(1), answers({}), now)).rejects.toThrow("Go is not in");
});

test("news, none and no answer end the command with a code each", async () => {
  const say = vi.spyOn(console, "log").mockImplementation(() => {});
  const fail = vi.spyOn(console, "error").mockImplementation(() => {});
  const all: Ask = async (url, body) => {
    if (url.startsWith("https://go.dev/")) return [{ version: "go99.0.0" }];
    if (url.startsWith("https://proxy.golang.org/")) return "v0.0.1\n";
    return { results: (body as { queries: object[] }).queries.map(() => ({})) };
  };
  const go = readGoModules().find(({ name }) => name === "Go")?.version;
  const none: Ask = async (url, body) =>
    url.startsWith("https://go.dev/") ? [{ version: `go${go}` }] : all(url, body);
  try {
    expect(await runWay(["news"], none)).toBe(0);
    expect(await runWay(["news"], all)).toBe(3);
    expect(say.mock.calls.flat()).toEqual([
      "Go and every module are up to date.",
      expect.stringMatching(/^Go .* gets no repairs any more/),
    ]);
    expect(
      await runWay(["news"], () => Promise.reject(new Error("go.dev could not be asked"))),
    ).toBe(1);
    expect(fail.mock.calls.flat()).toEqual(["go.dev could not be asked"]);
  } finally {
    say.mockRestore();
    fail.mockRestore();
  }
});

test("a build is for each processor, or for the one that it names", () => {
  expect(platformsToBuild([])).toEqual(wayPlatforms);
  expect(platformsToBuild(["linux-arm64"])).toEqual(["linux-arm64"]);
  expect(platformsToBuild(["win32-x64"])).toBeUndefined();
  expect(platformsToBuild(["linux-x64", "linux-arm64"])).toBeUndefined();
});

test("an unknown command does nothing but show the usage", async () => {
  const folder = mkdtempSync(join(tmpdir(), "way-"));
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("XDG_CACHE_HOME", folder);
  try {
    expect(await runWay([])).toBe(2);
    expect(await runWay(["build", "--publish"])).toBe(2);
    expect(await runWay(["check", "linux-x64"])).toBe(2);
    expect(said.mock.calls.flat().join("\n")).toContain("Usage: pnpm way");
  } finally {
    vi.unstubAllEnvs();
    said.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
});
