import { appendFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// One byte per 16 KiB delta lets concurrent writers share an append-only count without overwriting one another.
const unit = 16 * 1024;
const progress = (home: string) => join(home, "flood-progress");

export function startCountingPayload(home: string) {
  writeFileSync(progress(home), "", { flag: "wx" });
}

export function wrotePayload(bytes: number, home = homedir()) {
  if (!existsSync(progress(home))) return;
  if (bytes % unit !== 0) throw new Error("Expected whole 16 KiB units");
  appendFileSync(progress(home), Buffer.alloc(bytes / unit));
}

export function payloadBytes(home: string) {
  return statSync(progress(home)).size * unit;
}
