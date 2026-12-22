import { compareVersions, parseVersion } from "@whaleshark/protocol";
import {
  isReleaseVersion,
  limits,
  payload,
  releaseKind,
  signatureName,
  sumsName,
} from "../../../../scripts/release-manifest";
import { isRecord } from "../record";
import { signatureLimit, verify } from "./signature";
import { readSignedList } from "./signed-list";
import {
  Missing,
  nightlyPointer,
  releases,
  Requests,
  timed,
  Unreadable,
  type Receive,
} from "./requests";

/** Whether `value` is the version of a stable or a nightly release. */
export function release(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 && isReleaseVersion(value);
}

/** Whether `version` is a later release of the same kind as `running`. */
export function newer(version: string, running: string) {
  return (
    release(version) &&
    release(running) &&
    releaseKind(version) === releaseKind(running) &&
    compareVersions(parseVersion(version)!, parseVersion(running)!) > 0
  );
}

export interface Offer {
  version: string;
  digest: string;
  serverDigest?: string;
}

export class Unsigned extends Error {}

function asset(version: string, group: string) {
  return payload(version).find((file) => file.group === group)!;
}

function download(version: string, name: string) {
  return releases + "/download/v" + version + "/" + name;
}

const pointerLimit = limits.sums;

function pointedVersion(bytes: Buffer) {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (isRecord(value) && release(value.version) && releaseKind(value.version) === "nightly")
      return value.version;
  } catch {
    return;
  }
  return;
}

export function releaseFeed(
  running: string,
  key: string,
  platform: "linux" | "windows",
  requests = new Requests(running),
) {
  const kind = releaseKind(running);
  async function read(url: string, signal: AbortSignal, limit: number) {
    const chunks: Buffer[] = [];
    await requests.file(url, signal, limit, async (chunk) => {
      chunks.push(chunk);
    });
    return Buffer.concat(chunks);
  }
  async function newestNightly(signal: AbortSignal) {
    try {
      return pointedVersion(await read(nightlyPointer, signal, pointerLimit));
    } catch (error) {
      if (error instanceof Missing) return;
      throw error;
    }
  }
  async function newestStable(signal: AbortSignal) {
    const version = await requests.latest(signal);
    if (!release(version) || releaseKind(version) !== "stable") throw new Unreadable();
    return version;
  }
  return {
    check(signal: AbortSignal) {
      return timed(signal, 120000, async (stop) => {
        const version = await (kind === "nightly" ? newestNightly(stop) : newestStable(stop));
        if (!release(running)) throw new Unreadable();
        if (version === undefined || !newer(version, running)) return;
        const sums = await read(download(version, sumsName), stop, limits.sums);
        const signature = await read(download(version, signatureName), stop, signatureLimit).catch(
          (error: unknown) => {
            if (error instanceof Missing) throw new Unsigned();
            throw error;
          },
        );
        if (!verify(sums, signature.toString(), key, kind).ok) throw new Unsigned();
        try {
          const digests = readSignedList(sums);
          const digest = digests.get(asset(version, platform).name);
          if (!digest) throw new Unreadable();
          if (platform === "linux") return { version, digest };
          const serverDigest = digests.get(asset(version, "list").name);
          if (!serverDigest) throw new Unreadable();
          return { version, digest, serverDigest };
        } catch {
          throw new Unreadable();
        }
      });
    },
    image(offer: Offer, signal: AbortSignal, receive: Receive) {
      if (!newer(offer.version, running)) throw new Unreadable();
      const { name, limit } = asset(offer.version, platform);
      return timed(signal, 1800000, (stop) =>
        requests.file(download(offer.version, name), stop, limit, receive),
      );
    },
  };
}
