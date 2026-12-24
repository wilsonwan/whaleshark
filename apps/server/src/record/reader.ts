import { execFile } from "node:child_process";
import { serverArgs } from "../paths.ts";

const limitMs = 60_000;

/**
 * Asks the record in a process of its own, because reading a record of many days takes a while and
 * a lot of memory. Gives what it printed, or the code it ended with.
 */
export function askRecord(
  dataDir: string,
  question: readonly string[],
  maxBytes: number,
): Promise<{ text: string } | { code: number | string | undefined }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      serverArgs(["record", ...question, "--data-dir", dataDir]),
      { encoding: "utf8", maxBuffer: maxBytes, timeout: limitMs, windowsHide: true },
      (error, text) => resolve(error ? { code: error.code ?? undefined } : { text }),
    );
  });
}
