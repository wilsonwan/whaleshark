import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  checkGradleWrapper,
  checksumLimit,
  jarLimit,
  propertiesLimit,
  type FetchLike,
} from "./gradle-wrapper-check.ts";

const jar = Buffer.from("the wrapper jar");
const sha = createHash("sha256").update(jar).digest("hex");
const sum = "4f2135b741f272acc88c168a52202a0a63fceee0cd61ee753da79694cd2b1e4b";

let root: string;
let propertiesPath: string;
let jarPath: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-wrapper-"));
  propertiesPath = join(root, "gradle-wrapper.properties");
  jarPath = join(root, "gradle-wrapper.jar");
  writeFileSync(jarPath, jar);
  writeProperties();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeProperties(
  url = "https\\://services.gradle.org/distributions/gradle-9.9.3-bin.zip",
  extra = `distributionSha256Sum=${sum}\n`,
) {
  writeFileSync(
    propertiesPath,
    `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${url}\n${extra}`,
  );
}

const reply =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });
const run = (fetch: FetchLike, timeoutMs?: number) =>
  checkGradleWrapper({ propertiesPath, jarPath, fetch, timeoutMs });

test("a matching jar passes, fetching the checksum of its version", async () => {
  const fetch = vi.fn<FetchLike>(reply(`${sha}\n`));
  await expect(run(fetch)).resolves.toMatch(/matches.*9\.9\.3/);
  expect(fetch.mock.calls[0]![0]).toBe(
    "https://services.gradle.org/distributions/gradle-9.9.3-wrapper.jar.sha256",
  );
});

test("a published checksum in upper case matches", async () => {
  await expect(run(reply(sha.toUpperCase()))).resolves.toBeTypeOf("string");
});

test("a release candidate version is accepted", async () => {
  writeProperties("https\\://services.gradle.org/distributions/gradle-10.0-rc-2-all.zip");
  const fetch = vi.fn<FetchLike>(reply(sha));
  await run(fetch);
  expect(fetch.mock.calls[0]![0]).toContain("gradle-10.0-rc-2-wrapper");
});

test("one changed byte fails", async () => {
  writeFileSync(jarPath, Buffer.from("the wrapper jaR"));
  await expect(run(reply(sha))).rejects.toThrow(/Gradle publishes/);
});

test("a checksum reply over 1 KiB fails", async () => {
  await expect(run(reply(sha + " ".repeat(checksumLimit - 63)))).rejects.toThrow(/more than 1024/);
});

test("a checksum reply of exactly 1 KiB is read, then fails as no checksum", async () => {
  await expect(run(reply(" ".repeat(checksumLimit)))).rejects.toThrow(
    /did not answer with a SHA-256/,
  );
});

test("a reply that is not a SHA-256 fails", async () => {
  await expect(run(reply("<html>"))).rejects.toThrow(/did not answer with a SHA-256/);
});

test("a non-200 reply fails", async () => {
  await expect(run(reply(sha, 404))).rejects.toThrow(/answered 404/);
});

test("a failed fetch fails", async () => {
  await expect(
    run(async () => {
      throw new Error("offline");
    }),
  ).rejects.toThrow("offline");
});

test("a fetch that outlasts the time limit fails", async () => {
  const hang: FetchLike = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  await expect(run(hang, 10)).rejects.toThrow();
});

test("a reply body that outlasts the time limit fails", async () => {
  const stall: FetchLike = async (_url, { signal }) =>
    new Response(
      new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason));
        },
      }),
    );
  await expect(run(stall, 10)).rejects.toThrow();
});

test.each(["9.9.3/../../x", "9.9.3-rc", "9.9.3-rc-1-x", "9.9.3 ", "latest", "9..3."])(
  "the version %j is refused before any fetch",
  async (version) => {
    writeProperties(`https\\://services.gradle.org/distributions/gradle-${version}-bin.zip`);
    const fetch = vi.fn<FetchLike>(reply(sha));
    await expect(run(fetch)).rejects.toThrow(/version|distribution/);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("a distribution URL on another host is refused before any fetch", async () => {
  writeProperties("https\\://example.com/distributions/gradle-9.9.3-bin.zip");
  const fetch = vi.fn<FetchLike>(reply(sha));
  await expect(run(fetch)).rejects.toThrow(/not a Gradle distribution/);
  expect(fetch).not.toHaveBeenCalled();
});

test("a missing or malformed distributionSha256Sum fails before any fetch", async () => {
  const fetch = vi.fn<FetchLike>(reply(sha));
  writeProperties(undefined, "");
  await expect(run(fetch)).rejects.toThrow(/distributionSha256Sum/);
  writeProperties(undefined, "distributionSha256Sum=abc\n");
  await expect(run(fetch)).rejects.toThrow(/distributionSha256Sum/);
  expect(fetch).not.toHaveBeenCalled();
});

test("a properties file over its limit fails", async () => {
  writeFileSync(propertiesPath, "#".repeat(propertiesLimit + 1));
  await expect(run(reply(sha))).rejects.toThrow(/larger than/);
});

test("a jar over its limit fails", async () => {
  writeFileSync(jarPath, Buffer.alloc(jarLimit + 1));
  await expect(run(reply(sha))).rejects.toThrow(/larger than/);
});
