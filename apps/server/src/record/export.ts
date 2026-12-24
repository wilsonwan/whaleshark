import { errorCode, type Result } from "@whaleshark/protocol";
import { exitCode } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { askRecord } from "./reader.ts";

/** With its quotes escaped it fits in one frame. */
const maxTextBytes = 7 * 1024 * 1024;
const leastHours = 0.25;

export const noRecord = () =>
  new MethodError(
    errorCode.notFound,
    "This computer keeps no record of what happened. It is turned off in its settings.",
  );
export const unreadableRecord = () =>
  new MethodError(errorCode.internal, "The record of what happened could not be read.");

/**
 * The exported record of the last hours, or of fewer hours when that is too long for one reply.
 */
export async function exportRecord(
  dataDir: string,
  hours: number,
  maxBytes = maxTextBytes,
): Promise<Result<"record.export">> {
  for (let some = hours; some >= leastHours; some /= 2) {
    const minutes = Math.ceil(some * 60);
    const exported = await askRecord(dataDir, ["export", "--since", `${minutes}m`], maxBytes);
    if ("text" in exported) return { text: exported.text, hours: minutes / 60 };
    if (exported.code === exitCode.unusable) throw noRecord();
    if (exported.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") break;
  }
  throw unreadableRecord();
}
