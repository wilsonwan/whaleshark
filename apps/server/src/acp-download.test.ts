import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { AcpDownload, recoverDownloads } from "./acp-download.ts";
import { findProgram } from "./agent-program.ts";
import { tgzOf } from "./read-aloud/test-tar.ts";
import { testZip } from "./test-zip.ts";

const program = Buffer.from("sample executable");
const member = "bin/pebble";
const entry = {
  key: "pebble",
  name: "Pebble",
  version: "1.0.0",
  description: "",
  command: "./" + member,
  args: [],
  missing: false,
  download: {},
};

function fixture(bytes: Buffer) {
  const dir = mkdtempSync(join(tmpdir(), "agent-install-"));
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(new Uint8Array(bytes)));
  onTestFinished(() => {
    request.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, request, files: () => readdirSync(join(dir, "acp-programs")) };
}

test.each([
  { name: "pebble", bytes: program },
  { name: "pebble.gz", bytes: gzipSync(program) },
  {
    name: "pebble.zip",
    bytes: testZip([
      ["readme", Buffer.from("details")],
      [member, program],
    ]),
  },
  { name: "pebble.tar.gz", bytes: tgzOf([{ name: member, content: program, prefixed: true }]) },
])("the program from $name survives a restart after publication", async ({ name, bytes }) => {
  const { dir, files, request } = fixture(bytes);
  const checking = vi.fn();
  const attempt = new AcpDownload(dir);
  const download = {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const path = await attempt.prepare(
    { ...entry, download },
    "https://example.org/" + name,
    new AbortController().signal,
    checking,
  );
  expect(request).toHaveBeenCalledOnce();
  expect(checking).toHaveBeenCalledOnce();
  expect(statSync(path).mode & 0o777).toBe(0o700);
  const saved = attempt.publish(path);
  recoverDownloads(dir, new Set([dirname(saved)]));
  expect(files()).toHaveLength(1);
  if (name.endsWith(".zip"))
    expect(readFileSync(join(dirname(saved), "..", "readme"), "utf8")).toBe("details");
  else expect(readdirSync(dirname(saved))).toEqual(["pebble"]);
  expect(readFileSync(saved)).toEqual(program);
});

test("recovery discards a candidate interrupted between checking and saving", async () => {
  const { dir, files } = fixture(program);
  const attempt = new AcpDownload(dir);
  const path = await attempt.prepare(
    entry,
    "https://example.org/agent",
    new AbortController().signal,
    () => {},
  );
  attempt.publish(path);
  recoverDownloads(dir, new Set());
  expect(files()).toEqual([]);
});

test("a redirect loop ends before a program is written", async () => {
  const { dir, files, request } = fixture(program);
  request.mockImplementation(
    async () => new Response(null, { status: 302, headers: { location: "/again" } }),
  );
  const attempt = new AcpDownload(dir);
  await expect(
    attempt.prepare(entry, "https://example.org/agent", new AbortController().signal, () => {}),
  ).rejects.toThrow("HTTPS");
  expect(request).toHaveBeenCalledTimes(6);
  attempt.finish(false);
  expect(files()).toEqual([]);
});

const companion = "bin/lib/helper";
const launcher = Buffer.from('#!/bin/sh\nexec "$(dirname "$0")/lib/helper"\n');
const helper = Buffer.from("#!/bin/sh\nexit 0\n");
const bundle = gunzipSync(
  tgzOf([
    { name: member, content: launcher },
    { name: companion, content: helper },
  ]),
);
bundle.write("0000755", 1024 + 100);

async function prepare(bytes: Buffer, name: string) {
  const { dir } = fixture(bytes);
  const attempt = new AcpDownload(dir);
  const path = await attempt.prepare(
    entry,
    "https://example.org/" + name,
    new AbortController().signal,
    () => {},
  );
  return { dir, attempt, path };
}

test.each([
  { name: "agent.tar.gz", bytes: gzipSync(bundle) },
  {
    name: "agent.zip",
    bytes: testZip([
      [member, launcher],
      [companion, helper, 0o755],
    ]),
  },
])(
  "$name keeps a launcher's executable helpers during inspection and after publication",
  async ({ name, bytes }) => {
    const { dir, attempt, path } = await prepare(bytes, name);
    async function check(command: string) {
      const file = join(dirname(command), "lib/helper");
      expect(readFileSync(file)).toEqual(helper);
      expect(statSync(file).mode & 0o100).toBe(0o100);
      const child = spawn(command, [], { stdio: "ignore" });
      await once(child, "close");
      expect(child.exitCode).toBe(0);
    }
    await check(path);
    const saved = attempt.publish(path);
    expect(saved.endsWith(join("bin", "pebble"))).toBe(true);
    recoverDownloads(dir, new Set([dirname(saved)]));
    await check(saved);
  },
);

function pax(key: string, value: string) {
  const body = " " + key + "=" + value + "\n";
  let size = Buffer.byteLength(body) + 1;
  while (size !== Buffer.byteLength(size + body)) size = Buffer.byteLength(size + body);
  return size + body;
}
function extended(kind: string, value: string) {
  const bytes = gunzipSync(
    tgzOf([
      { name: "metadata", content: value },
      { name: "short", content: helper },
      { name: member, content: program },
    ]),
  );
  bytes.write(kind, 156);
  return bytes;
}

test.each(["x", "L"])("tar metadata %s names the next file only", async (kind) => {
  const name = "bin/" + "long".repeat(30) + "/helper";
  const bytes = extended(kind, kind === "x" ? pax("path", name) : name + "\0");
  const { path } = await prepare(bytes, "agent.tar");
  expect(readFileSync(path)).toEqual(program);
  expect(readFileSync(join(dirname(path), "..", name))).toEqual(helper);
});
test("global and per-file PAX timestamps can precede the program", async () => {
  const bytes = extended("g", pax("mtime", "123.45"));
  const { path } = await prepare(
    Buffer.concat([bytes.subarray(0, 1024), extended("x", pax("mtime", "123.46"))]),
    "agent.tar",
  );
  expect(readFileSync(path)).toEqual(program);
});
test.each(["x", "L"])(
  "tar metadata %s cannot redirect a file outside the installation",
  async (kind) => {
    const name = "../other";
    await expect(
      prepare(extended(kind, kind === "x" ? pax("path", name) : name + "\0"), "agent.tar"),
    ).rejects.toThrow("unsafe");
  },
);

const bzip = findProgram("bzip2", ["/usr/bin", "/bin"]);
test.runIf(!!bzip)("a bzip2 tarball yields the declared launcher and its files", async () => {
  const bytes = Buffer.from(
    "QlpoOTFBWSZTWcJtxk8AAI5bgcqAwAD3gBEAeufeQAAECAggAJKGqMnqaepkADQ0aaeoEikj01NqMamm1AaA0181uLGODADvtSQjDG0gSC+m8mSEIYDU/fPQoRBRGCM62CJ7M3kOmJgQKwtkRYX8fFDrFH580RmkklP9jSYBLqMOFxEztaNMwhO+YJ2qyX41uqJB/F3JFOFCQwm3GTw=",
    "base64",
  );
  const { path } = await prepare(bytes, "agent.tar.bz2");
  expect(readFileSync(path)).toEqual(program);
  expect(readFileSync(join(dirname(path), "lib/helper"), "utf8")).toBe("support program");
});

test.each([290885111, 562870904])(
  "a transfer of %i bytes passes the size gate and still checks for truncation",
  async (bytes) => {
    const { dir, request } = fixture(program);
    request.mockResolvedValueOnce(
      new Response("short", { headers: { "content-length": String(bytes) } }),
    );
    const attempt = new AcpDownload(dir);
    await expect(
      attempt.prepare(
        { ...entry, download: { bytes } },
        "https://example.org/agent",
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow("verification failed");
  },
);

test("the transfer cap still applies when the registry omitted the size", async () => {
  const { dir, request } = fixture(program);
  request.mockResolvedValueOnce(
    new Response("short", { headers: { "content-length": String(1024 ** 3 + 1) } }),
  );
  const attempt = new AcpDownload(dir);
  await expect(
    attempt.prepare(entry, "https://example.org/agent", new AbortController().signal, () => {}),
  ).rejects.toThrow("too large");
});

test("the expanded limit counts companions as well as the launcher", async () => {
  const bytes = testZip([
    [member, program],
    [companion, helper],
  ]);
  const last = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  bytes.writeUInt32LE(0xfffffffe, last + 24);
  await expect(prepare(bytes, "agent.zip")).rejects.toThrow("too large");
});

test("a link beside the launcher is rejected", async () => {
  const bytes = tgzOf([
    { name: member, content: program },
    { name: companion, type: "link" },
  ]);
  await expect(prepare(bytes, "agent.tar.gz")).rejects.toThrow("link");
});

test("a ZIP cannot overwrite an earlier helper through a second name", async () => {
  const bytes = testZip([
    [member, program],
    [companion, helper],
    ["./" + companion, program],
  ]);
  await expect(prepare(bytes, "agent.zip")).rejects.toThrow();
});
