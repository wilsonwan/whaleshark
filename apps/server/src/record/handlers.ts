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
  let last: Promise<unknown> = Promise.resolve();
  return {
    "record.add": (params, { client }) => {
      apps.add(params, client);
      return {};
    },
    "record.export": ({ hours }) => {
      const exported = last.then(async () => {
        await record.flushed();
        return exportRecord(dataDir, hours);
      });
      last = exported.catch(() => {});
      return exported;
    },
    "record.report": async ({ range, zone }) => {
      if (!record.isOn) {
        reports.forget();
        throw noRecord();
      }
      await record.flushed();
      return reports.report({ range, zone: isZone(zone) ? zone : "UTC" });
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
