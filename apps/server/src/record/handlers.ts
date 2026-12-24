import type { Handlers } from "../methods.ts";
import { AppEntries } from "./apps.ts";
import { exportRecord } from "./export.ts";
import { record } from "./index.ts";

export function recordHandlers(dataDir: string): Pick<Handlers, "record.add" | "record.export"> {
  const apps = new AppEntries(record);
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
  };
}
