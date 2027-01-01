import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vite-plus/test";
import { registry, releases } from "./acp-registry.ts";

const row = {
  id: "pebble",
  name: "Pebble",
  description: "One\nline",
  version: "1.0.0",
  distribution: {
    npx: { package: "pebble@1.0.0", args: ["--acp"], env: { FAST_AGENT_MODE: "chat" } },
  },
};
const data = {
  version: "1.0.0",
  agents: [
    row,
    { ...row, id: "stone", distribution: { uvx: { package: "stone==1.0.0" } } },
    { ...row, id: "rock", distribution: { binary: {} } },
    { ...row, id: "codex-acp" },
  ],
};
test("only pinned runners, with separate arguments and a single line", () => {
  expect(releases(data)).toMatchObject([
    {
      command: "npx",
      args: ["-y", "pebble@1.0.0", "--acp"],
      description: "One line",
      defaults: { FAST_AGENT_MODE: "chat" },
    },
    { command: "uvx", args: ["stone==1.0.0"] },
  ]);
  for (const value of ["-c", "pebble@latest", "pebble@2.0.0", "https://example.com"])
    expect(() =>
      releases({ ...data, agents: [{ ...row, distribution: { npx: { package: value } } }] }),
    ).toThrow();
});
test("offline, malformed and oversized responses leave the last good list intact", async () => {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  try {
    const good = await registry(dir, async () => Response.json(data));
    expect(good.cached).toBe(false);
    for (const reply of [
      async () => {
        throw new Error("offline");
      },
      async () => Response.json({}),
      async () => new Response(" ".repeat(1024 * 1024) + JSON.stringify(data)),
    ]) {
      expect(await registry(dir, reply)).toEqual({ ...good, cached: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("opening the registry makes only one request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const base = "https://cdn.agentclientprotocol.com/registry/v1/latest/";
  const requests: string[] = [];
  try {
    const result = await registry(dir, async (url, options) => {
      if (typeof url !== "string") throw new Error("Expected a registry address");
      requests.push(url);
      expect(options?.redirect).toBe("error");
      if (url === base + "registry.json")
        return Response.json({
          ...data,
          agents: [
            { ...row, icon: base + "pebble.svg" },
            { ...row, id: "other", icon: "https://example.org/other.svg" },
          ],
        });
      return new Response("<svg/>");
    });
    expect(requests).toEqual([base + "registry.json"]);
    expect(result.entries).toHaveLength(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a valid second runner is offered when the first is unpinned", () => {
  const distribution = { npx: { package: "pebble" }, uvx: { package: "pebble==1.0.0" } };
  expect(releases({ ...data, agents: [{ ...row, distribution }] })[0]).toMatchObject({
    command: "uvx",
    args: ["pebble==1.0.0"],
  });
});

test("the registry ID for built-in Antigravity is excluded even for binary-only releases", () => {
  const binary = {
    "linux-x86_64": {
      archive: "https://example.org/agent.tgz",
      cmd: "./antigravity",
      args: ["acp", "--process-per-session"],
    },
  };
  const agents = [row, { ...row, id: "antigravity-acp", distribution: { binary } }];
  expect(releases({ ...data, agents }, "linux", "x64").map((entry) => entry.key)).toEqual([
    "pebble",
  ]);
});

test("a server offers its own build once and prefers a pinned runner", () => {
  const binary = {
    "linux-x86_64": {
      archive: "https://example.org/linux.tgz",
      cmd: "./bin/stone",
      args: ["run"],
      size: 765,
      sha256: "ab".repeat(32),
    },
    "linux-aarch64": { archive: "https://example.org/arm.zip", cmd: "stone-arm" },
    "darwin-aarch64": { archive: "https://example.org/mac.zip", cmd: "stone-mac" },
  };
  const downloadable = {
    ...row,
    repository: "https://example.org/source",
    website: "https://example.org/docs",
    distribution: { binary, npx: { package: "unpinned" } },
  };
  const fixture = {
    ...data,
    agents: [
      downloadable,
      downloadable,
      { ...downloadable, id: "pi" },
      { ...row, id: "runner", distribution: { binary, ...row.distribution } },
    ],
  };
  expect(releases(fixture, "linux", "x64")).toMatchObject([
    {
      key: "pebble",
      command: "./bin/stone",
      args: ["run"],
      source: downloadable.repository,
      docs: downloadable.website,
      download: { bytes: 765, sha256: "ab".repeat(32) },
    },
    { key: "runner", command: "npx" },
  ]);
  expect(releases(fixture, "linux", "arm64")[0]?.command).toBe("stone-arm");
  expect(releases(fixture, "darwin", "arm64")[0]?.command).toBe("stone-mac");
  expect(releases(fixture, "win32", "x64").map((entry) => entry.key)).toEqual(["runner"]);
});

test("browsing and reopening a saved binary list never request an archive", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "binary-list-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const build = { archive: "https://example.org/pebble", cmd: "pebble" };
  const agents = [
    build,
    { ...build, archive: "http://example.org/plain" },
    { ...build, cmd: "../other" },
    { ...build, sha256: "bad" },
  ].map((item, index) => ({
    ...row,
    id: "pebble" + index,
    distribution: { binary: { [process.platform + "-" + process.arch]: item } },
  }));
  const requests: string[] = [];
  const list = await registry(dir, async (url) => {
    if (typeof url !== "string") throw new Error("Expected a registry address");
    requests.push(url);
    return Response.json({ ...data, agents });
  });
  expect(requests).toEqual([
    "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
  ]);
  expect(list.entries).toMatchObject([{ key: "pebble0", download: {}, missing: false }]);
  expect(JSON.stringify(list)).not.toContain(build.archive);
  expect(
    await registry(dir, async () => {
      throw new Error("offline");
    }),
  ).toEqual({ ...list, cached: true });
});

test("the list skips unsupported archives and known transfers beyond the server budget", () => {
  const files = [
    { archive: "https://example.org/agent.tar.gz", bytes: 562870904 },
    { archive: "https://example.org/agent.tar.gz", bytes: 2 ** 31 },
    { archive: "https://example.org/agent.tar.xz" },
  ];
  const agents = files.map((file, i) => ({
    ...row,
    id: "agent" + i,
    distribution: { binary: { "linux-x86_64": { cmd: "agent", ...file } } },
  }));
  expect(releases({ ...data, agents }, "linux", "x64").map((item) => item.key)).toEqual(["agent0"]);
});
