import { compareVersions, parseVersion } from "@whaleshark/protocol";
import {
  limits,
  payload,
  readSums,
  signatureName,
  sumsName,
} from "../../../../scripts/release-manifest";
import { signatureLimit, verify } from "./signature";
import { Missing, releases, Requests, timed, Unreadable, type Receive } from "./requests";

export function release(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 11 || value === "0.0.0") return false;
  const parsed = parseVersion(value);
  return (
    !!parsed &&
    parsed.build === undefined &&
    !parsed.prerelease.length &&
    [parsed.major, parsed.minor, parsed.patch].every((part) => part.length <= 3)
  );
}

export function newer(version: string, running: string) {
  return (
    release(version) &&
    release(running) &&
    compareVersions(parseVersion(version)!, parseVersion(running)!) > 0
  );
}

export interface Offer {
  version: string;
  digest: string;
  serverDigest?: string;
}

export class Unsigned extends Error {}

function download(version: string, name: string) {
  return releases + "/download/v" + version + "/" + name;
}

export function releaseFeed(
  running: string,
  key: string,
  platform: "linux" | "windows",
  requests = new Requests(running),
) {
  return {
    check(signal: AbortSignal) {
      return timed(signal, 120000, async (stop) => {
        const version = await requests.latest(stop);
        if (!release(version) || !release(running)) throw new Unreadable();
        if (!newer(version, running)) return;
        async function read(name: string, limit: number) {
          const chunks: Buffer[] = [];
          await requests.file(download(version, name), stop, limit, async (chunk) => {
            chunks.push(chunk);
          });
          return Buffer.concat(chunks);
        }
        const sums = await read(sumsName, limits.sums);
        const signature = await read(signatureName, signatureLimit).catch((error: unknown) => {
          if (error instanceof Missing) throw new Unsigned();
          throw error;
        });
        if (!verify(sums, signature.toString(), key).ok) throw new Unsigned();
        try {
          const manifest = readSums(sums);
          if (manifest.version !== version) throw new Unreadable();
          const { digest } = manifest.entries.find((file) => file.group === platform)!;
          if (platform === "linux") return { version, digest };
          return {
            version,
            digest,
            serverDigest: manifest.entries.find((file) => file.group === "list")!.digest,
          };
        } catch {
          throw new Unreadable();
        }
      });
    },
    image(offer: Offer, signal: AbortSignal, receive: Receive) {
      if (!newer(offer.version, running)) throw new Unreadable();
      const { name, limit } = payload(offer.version).find((file) => file.group === platform)!;
      return timed(signal, 1800000, (stop) =>
        requests.file(download(offer.version, name), stop, limit, receive),
      );
    },
  };
}
