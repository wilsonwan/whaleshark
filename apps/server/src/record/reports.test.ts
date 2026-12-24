import { expect, test, vi } from "vite-plus/test";
import type { DiagnosticsReport } from "@whaleshark/protocol";
import type { Reports } from "./ask/report.ts";
import { RecordReports } from "./reports.ts";

const reportOf = (from: number): DiagnosticsReport => ({
  from,
  to: from,
  compared: false,
  findings: [],
  columns: [],
  things: [],
  turns: [],
});
const answers = (n: number): Reports => ({
  day: reportOf(n),
  week: reportOf(n + 1),
  update: reportOf(n + 2),
});

function reading() {
  let now = 0;
  const waiting: { resolve: (reports: Reports) => void; reject: (error: Error) => void }[] = [];
  const read = vi.fn(
    (_zone: string) =>
      new Promise<Reports>((resolve, reject) => {
        waiting.push({ resolve, reject });
      }),
  );
  const reports = new RecordReports("/nowhere", { read, now: () => now });
  const begun = (count: number) => vi.waitFor(() => expect(read).toHaveBeenCalledTimes(count));
  return { reports, read, waiting, begun, pass: (ms: number) => (now += ms) };
}

test("who asks at the same time or soon after shares one reading", async () => {
  const { reports, read, waiting, begun, pass } = reading();
  const both = Promise.all([
    reports.report({ range: "day", zone: "UTC" }),
    reports.report({ range: "week", zone: "UTC" }),
  ]);
  await begun(1);
  pass(60_000);
  waiting[0]!.resolve(answers(10));
  expect((await both).map(({ from }) => from)).toEqual([10, 11]);
  expect((await reports.report({ range: "update", zone: "UTC" })).from).toBe(12);
  expect(read).toHaveBeenCalledTimes(1);
  pass(10_001);
  const later = reports.report({ range: "day", zone: "UTC" });
  await begun(2);
  waiting[1]!.resolve(answers(20));
  expect((await later).from).toBe(20);
});

test("two time zones are read one after the other, also when the first cannot be read", async () => {
  const { reports, read, waiting, begun } = reading();
  const first = reports.report({ range: "day", zone: "UTC" });
  const second = reports.report({ range: "day", zone: "Europe/Lisbon" });
  await begun(1);
  waiting[0]!.reject(new Error("unreadable"));
  await expect(first).rejects.toThrow("unreadable");
  await begun(2);
  expect(read).toHaveBeenLastCalledWith("Europe/Lisbon");
  waiting[1]!.resolve(answers(5));
  expect((await second).from).toBe(5);
});

test("a reading that failed is tried again, and a deleted record is forgotten", async () => {
  const { reports, waiting, begun } = reading();
  const first = reports.report({ range: "day", zone: "UTC" });
  await begun(1);
  waiting[0]!.reject(new Error("unreadable"));
  await expect(first).rejects.toThrow("unreadable");
  const second = reports.report({ range: "day", zone: "UTC" });
  await begun(2);
  waiting[1]!.resolve(answers(1));
  await second;
  reports.forget();
  void reports.report({ range: "day", zone: "UTC" });
  await begun(3);
});
