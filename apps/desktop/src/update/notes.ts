import { withoutDownloads } from "../../../../scripts/release-manifest";
import { isRecord } from "../record";
import { release } from "./feed";
import { Missing, Requests, timed, Unreadable } from "./requests";

export type ReleaseNotes =
  | { notes: string }
  | { failure: "development" | "offline" | "missing" | "unreadable" };

export const releaseByTag = "https://api.github.com/repos/wilsonwan/whaleshark/releases/tags/v";
export const notesLimit = 256 * 1024;

function notesIn(reply: Buffer, version: string) {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(reply));
  } catch {
    throw new Unreadable();
  }
  if (!isRecord(value) || value.tag_name !== "v" + version || value.draft !== false)
    throw new Unreadable();
  // GitHub gives null for a release that was published without notes.
  const body = value.body ?? "";
  if (typeof body !== "string") throw new Unreadable();
  return withoutDownloads(body);
}

/**
 * Reads the published notes of the running version, without its downloads. A build that was never released is answered
 * without a request, and calls made while a read is under way share it.
 */
export function releaseNotes(
  version: string,
  packaged: boolean,
  requests = new Requests(version),
): () => Promise<ReleaseNotes> {
  let reading: Promise<ReleaseNotes> | undefined;
  async function read(): Promise<ReleaseNotes> {
    if (!packaged || !release(version)) return { failure: "development" };
    try {
      return await timed(new AbortController().signal, 30000, async (stop) => {
        const chunks: Buffer[] = [];
        await requests.page(releaseByTag + version, stop, notesLimit, async (chunk) => {
          chunks.push(chunk);
        });
        return { notes: notesIn(Buffer.concat(chunks), version) };
      });
    } catch (error) {
      if (error instanceof Missing) return { failure: "missing" };
      return { failure: error instanceof Unreadable ? "unreadable" : "offline" };
    }
  }
  return () =>
    (reading ??= read().finally(() => {
      reading = undefined;
    }));
}
