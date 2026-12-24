import type { Handlers } from "../methods.ts";
import { isZone } from "./ask/here.ts";
import { AppEntries } from "./apps.ts";
import { exportRecord, noRecord } from "./export.ts";
import { record } from "./index.ts";
import { RecordReports } from "./reports.ts";

type RecordMethod = "record.add" | "record.export" | "record.report";

export function recordHandlers(dataDir: string): Pick<Handlers, RecordMethod> {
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
  };
}
