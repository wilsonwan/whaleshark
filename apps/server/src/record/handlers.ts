import type { Handlers } from "../methods.ts";
import { isZone } from "./ask/here.ts";
import { AppEntries } from "./apps.ts";
import { exportRecord, noRecord } from "./export.ts";
import { record } from "./index.ts";
import type { RecordReceiver } from "./receiver.ts";
import { RecordReports } from "./reports.ts";

type RecordMethod =
  | "record.add"
  | "record.export"
  | "record.report"
  | "record.receiver"
  | "record.setReceiver"
  | "record.removeReceiver"
  | "record.testReceiver";

export function recordHandlers(
  dataDir: string,
  receiver: RecordReceiver,
): Pick<Handlers, RecordMethod> {
  const apps = new AppEntries(record);
  const reports = new RecordReports(dataDir);
  let reading: AbortSignal | undefined;
  let last: Promise<unknown> = Promise.resolve();
  return {
    "record.add": (params, { client }) => {
      apps.add(params, client);
      return {};
    },
    "record.export": ({ hours }) => {
      if (!record.isOn) throw noRecord();
      const period = record.period;
      const exported = last.then(async () => {
        await record.flushed();
        if (period.aborted) throw noRecord();
        const result = await exportRecord(dataDir, hours);
        if (period.aborted) throw noRecord();
        return result;
      });
      last = exported.catch(() => {});
      return exported;
    },
    "record.report": async ({ range, zone }) => {
      if (!record.isOn) throw noRecord();
      const period = record.period;
      await record.flushed();
      if (period.aborted) throw noRecord();
      if (reading !== period) {
        reading = period;
        period.addEventListener("abort", () => reports.forget(), { once: true });
      }
      const report = await reports.report({ range, zone: isZone(zone) ? zone : "UTC" });
      if (period.aborted) throw noRecord();
      return report;
    },
    "record.receiver": () => receiver.state(),
    "record.setReceiver": async (params) => {
      await receiver.set(params);
      return {};
    },
    "record.removeReceiver": async () => {
      await receiver.remove();
      return {};
    },
    "record.testReceiver": async (params) => {
      await receiver.test(params);
      return {};
    },
  };
}
