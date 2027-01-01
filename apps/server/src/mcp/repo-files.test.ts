import { spawn, execFile, fork, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { encodeMessage } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { fakeAdapter } from "../fake-agent.ts";
import { useHarness } from "../files-test-support.ts";
import { repoFiles } from "./handlers.ts";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: vi.fn(),
  execFile: vi.fn(),
  fork: vi.fn(),
  spawnSync: vi.fn(() => ({ status: 1 })),
}));

const harness = useHarness();

test("the files reader checks the handle before reading and stops at the original size", async () => {
  const reads: number[] = [];
  const h = harness({
    system: (base) => ({
      ...base,
      async open(path) {
        const file = await base.open(path);
        return {
          ...file,
          read(...args) {
            reads.push(args[2]);
            appendFileSync(path, " ");
            return file.read(...args);
          },
        };
      },
    }),
  });
  const path = ".mcp.json";
  const read = () => repoFiles(h.files, "p", []);
  h.write(path, "{}".padEnd(256 * 1024 + 1));
  expect(await read()).toMatchObject({ files: [{ reason: expect.any(String) }] });
  expect(reads).toEqual([]);
  h.write(path, "{}");
  expect(await read()).toMatchObject({ files: [{ reason: expect.any(String) }] });
  expect(reads).toEqual([2]);
});

test("adapter filenames are root entries, deduplicated, and commands stay text", async () => {
  const h = harness();
  const config = JSON.stringify({
    mcpServers: { example: { command: join(h.project, "never-start"), env: { EMPTY: "" } } },
  });
  h.write(".mcp.json", config);
  h.write("another.json", config);
  h.write("nested/file", config);
  const adapter = {
    ...fakeAdapter,
    projectMcpFiles: () => [".mcp.json", "another.json", "nested/file", "bad\nname", ".", ".."],
  };
  vi.clearAllMocks();
  const { files } = await repoFiles(h.files, "p", [adapter]);
  expect(files.map((file) => file.file)).toEqual([".mcp.json", "another.json"]);
  expect(files[1]).toMatchObject({
    servers: [
      {
        transport: {
          command: join(h.project, "never-start"),
          secretEnv: [{ name: "EMPTY", set: false }],
        },
      },
    ],
  });
  expect(h.gitRuns.count).toBe(0);
  for (const start of [spawn, execFile, fork, spawnSync]) expect(start).not.toHaveBeenCalled();
});

test("a short page is refused even when its prefix is valid JSON", async () => {
  const result = await repoFiles(
    {
      read: async () => ({
        content: { kind: "text", text: "{}" },
        start: 0,
        size: 4,
        next: null,
        version: "v",
      }),
    },
    "p",
    [],
  );
  expect(result.files[0]).toMatchObject({ reason: expect.any(String) });
});

test("a 256 KiB file packed with short entries fits a single reply", async () => {
  const h = harness();
  const entries = Object.fromEntries(
    Array.from({ length: 10000 }, (_, i) => ["s" + i.toString(36), { command: "x" }]),
  );
  const config = JSON.stringify({ mcpServers: entries }).padEnd(256 * 1024);
  expect(config.length).toBe(256 * 1024);
  h.write(".mcp.json", config);
  const result = await repoFiles(h.files, "p", []);
  const file = result.files[0]!;
  expect("servers" in file && file.servers.length).toBe(10000);
  expect(encodeMessage({ type: "reply", id: 1, result }).length).toBeLessThan(4 * 1024 * 1024);
});

test("repository previews use the host's command paths and the stored Windows spelling", async () => {
  const h = harness();
  const put = (command: string) =>
    h.write(".mcp.json", JSON.stringify({ mcpServers: { notes: { command } } }));
  put("C:/Tools/notes.exe");
  expect(await repoFiles(h.files, "p", [], "win32")).toMatchObject({
    files: [{ servers: [{ transport: { command: "C:\\Tools\\notes.exe" } }] }],
  });
  expect(await repoFiles(h.files, "p", [], "linux")).toMatchObject({
    files: [{ reason: expect.any(String) }],
  });
  put("\\\\server\\share\\notes.exe");
  expect(await repoFiles(h.files, "p", [], "win32")).toMatchObject({
    files: [{ reason: expect.any(String) }],
  });
});

test.each(["win32", "linux", "darwin"] as const)(
  "repository previews on %s keep usable neighbours in order",
  async (platform) => {
    const h = harness();
    const preview = (mcpServers: object) => {
      h.write(".mcp.json", JSON.stringify({ mcpServers }));
      return repoFiles(h.files, "p", [], platform);
    };
    const windows = platform === "win32";
    const wrong = {
      foreign: { command: windows ? "/tools/notes" : "C:/Tools/notes.exe" },
      network: { command: "\\\\host\\share\\tool" },
      malformed: { command: "tool", env: { BAD: 42 } },
    };
    expect(await preview({})).toEqual({ files: [{ file: ".mcp.json", servers: [] }] });
    expect(await preview(wrong)).toMatchObject({
      files: [{ reason: expect.stringContaining("on this computer") }],
    });
    const result = await preview({
      first: {
        command: windows ? "C:/Tools/notes.exe" : "/tools/notes",
        env: { TOKEN: "private-value" },
      },
      ...wrong,
      last: { command: "tool" },
    });
    expect(result.files).toMatchObject([
      {
        servers: [
          {
            name: "first",
            transport: {
              command: windows ? "C:\\Tools\\notes.exe" : "/tools/notes",
              secretEnv: [{ name: "TOKEN", set: true }],
            },
          },
          { name: "last" },
        ],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("private-value");
  },
);
