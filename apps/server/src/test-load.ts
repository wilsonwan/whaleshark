import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

export function recordReply(home: string, value: number) {
  writeFileSync(join(home, "ping-progress"), String(value));
}

export function replyProgress(home: string) {
  return Number(readFileSync(join(home, "ping-progress"), "utf8"));
}

export async function floodWriter(total: number) {
  const home = homedir();
  if (!existsSync(progress(home))) return () => {};
  const { connectProtocolClient } = await import("./test-support.ts");
  const probe = await connectProtocolClient(join(home, "..", "data", "server.sock"));
  let written = 0;
  let answered = false;
  let reported = false;
  const start = 1024 * 1024;
  return (bytes: number) => {
    wrotePayload(bytes, home);
    written += bytes;
    if (written === start) {
      void probe.client
        .call("ping")
        .then(
          () => {
            answered = true;
          },
          () => {},
        )
        .finally(() => probe.close());
    }
    if (!answered && !reported && written - start > total / 2) {
      reported = true;
      appendFileSync(join(home, "pending-ping"), ".");
    }
  };
}

export function missedPing(home: string) {
  return existsSync(join(home, "pending-ping"));
}
