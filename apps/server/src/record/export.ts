import { execFile } from "node:child_process";
import { errorCode, type Result } from "@whaleshark/protocol";
import { exitCode } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import { serverArgs } from "../paths.ts";

/** With its quotes escaped it fits in one frame. */
const maxTextBytes = 7 * 1024 * 1024;
const limitMs = 60_000;
const leastHours = 0.25;

type Exported = { text: string } | "too_long" | "no_record" | "failed";

function run(dataDir: string, minutes: number, maxBytes: number): Promise<Exported> {
  const args = ["record", "export", "--since", `${minutes}m`, "--data-dir", dataDir];
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      serverArgs(args),
      { encoding: "utf8", maxBuffer: maxBytes, timeout: limitMs, windowsHide: true },
      (error, text) => {
        if (!error) resolve({ text });
        else if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") resolve("too_long");
        else resolve(error.code === exitCode.unusable ? "no_record" : "failed");
      },
    );
  });
}

/**
 * The exported record of the last hours, or of fewer hours when that is too long for one reply. It
 * is made in a process of its own, because reading a record of many days takes a while.
 */
export async function exportRecord(
  dataDir: string,
  hours: number,
  maxBytes = maxTextBytes,
): Promise<Result<"record.export">> {
  for (let some = hours; some >= leastHours; some /= 2) {
    const minutes = Math.ceil(some * 60);
    const exported = await run(dataDir, minutes, maxBytes);
    if (typeof exported === "object") return { text: exported.text, hours: minutes / 60 };
    if (exported === "no_record")
      throw new MethodError(
        errorCode.notFound,
        "This computer keeps no record of what happened. It is turned off in its settings.",
      );
    if (exported === "failed") break;
  }
  throw new MethodError(errorCode.internal, "The record of what happened could not be read.");
}
