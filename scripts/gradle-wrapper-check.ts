import { createHash } from "node:crypto";
import { readBounded } from "./android-bounded-read.ts";

export const propertiesLimit = 8 * 1024;
export const jarLimit = 1024 * 1024;
export const checksumLimit = 1024;
export const fetchTimeoutMs = 30_000;

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export interface WrapperCheck {
  propertiesPath: string;
  jarPath: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** Checks the committed wrapper jar against Gradle's published checksum; throws unless they match. */
export async function checkGradleWrapper(check: WrapperCheck): Promise<string> {
  const properties = parseProperties(readBounded(check.propertiesPath, propertiesLimit).toString());
  if (!/^[0-9a-f]{64}$/i.test(properties.get("distributionSha256Sum") ?? "")) {
    throw new Error("gradle-wrapper.properties has no valid distributionSha256Sum");
  }
  const version = gradleVersion(properties.get("distributionUrl"));
  const jar = readBounded(check.jarPath, jarLimit);

  const url = `https://services.gradle.org/distributions/gradle-${version}-wrapper.jar.sha256`;
  const published = (await fetchChecksum(url, check.fetch ?? fetch, check.timeoutMs)).trim();
  if (!/^[0-9a-f]{64}$/i.test(published)) {
    throw new Error(`${url} did not answer with a SHA-256`);
  }
  const actual = createHash("sha256").update(jar).digest("hex");
  if (actual !== published.toLowerCase()) {
    throw new Error(
      `The wrapper jar has SHA-256 ${actual}, but Gradle publishes ${published} for ${version}`,
    );
  }
  return `The wrapper jar matches the SHA-256 Gradle publishes for ${version}.`;
}

function parseProperties(text: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9.]+)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (match) properties.set(match[1]!, match[2]!.replaceAll("\\:", ":"));
  }
  return properties;
}

function gradleVersion(distributionUrl: string | undefined): string {
  const match =
    /^https:\/\/services\.gradle\.org\/distributions\/gradle-(.+)-(?:bin|all)\.zip$/.exec(
      distributionUrl ?? "",
    );
  if (!match) throw new Error(`distributionUrl is not a Gradle distribution: ${distributionUrl}`);
  const version = match[1]!;
  if (!/^\d+(?:\.\d+)*(?:-rc-\d+)?$/.test(version)) {
    throw new Error(`The Gradle version ${JSON.stringify(version)} is not digits, dots and -rc-N`);
  }
  return version;
}

async function fetchChecksum(
  url: string,
  fetchUrl: FetchLike,
  timeoutMs = fetchTimeoutMs,
): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  const reply = await fetchUrl(url, { signal });
  if (reply.status !== 200) throw new Error(`${url} answered ${reply.status}`);
  if (!reply.body) throw new Error(`${url} answered with no body`);
  const reader = reply.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > checksumLimit) {
      await reader.cancel();
      throw new Error(`${url} answered with more than ${checksumLimit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
