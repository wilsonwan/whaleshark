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
