import type { Params, Result } from "@whaleshark/protocol";
import { exitCode } from "../exit.ts";
import type { Reports } from "./ask/report.ts";
import { noRecord, unreadableRecord } from "./export.ts";
import { askRecord } from "./reader.ts";

const maxBytes = 32 * 1024 * 1024;
const freshMs = 10_000;

async function readReports(dataDir: string, zone: string): Promise<Reports> {
  const read = await askRecord(dataDir, ["report", `--zone=${zone}`], maxBytes);
  if ("text" in read) return JSON.parse(read.text) as Reports;
  throw read.code === exitCode.unusable ? noRecord() : unreadableRecord();
}

/** Reads once for all who ask at the same time or soon after, and one time zone after the other. */
export class RecordReports {
  #read: (zone: string) => Promise<Reports>;
  #now: () => number;
  #kept: { zone: string; until: number; reports: Promise<Reports> } | undefined;

  constructor(
    dataDir: string,
    {
      read = (zone: string) => readReports(dataDir, zone),
      now = () => performance.now(),
    }: { read?: (zone: string) => Promise<Reports>; now?: () => number } = {},
  ) {
    this.#read = read;
    this.#now = now;
  }

  async report({ range, zone }: Params<"record.report">): Promise<Result<"record.report">> {
    const kept = this.#kept;
    if (kept?.zone === zone && this.#now() < kept.until) return (await kept.reports)[range];
    const before = kept?.reports.catch(() => {});
    const next = {
      zone,
      until: Number.POSITIVE_INFINITY,
      reports: Promise.resolve(before).then(() => this.#read(zone)),
    };
    this.#kept = next;
    try {
      return (await next.reports)[range];
    } finally {
      next.until = this.#now() + freshMs;
      if (this.#kept === next) await next.reports.catch(() => (this.#kept = undefined));
    }
  }

  /** Nothing of a record that was deleted may be told. */
  forget(): void {
    this.#kept = undefined;
  }
}
