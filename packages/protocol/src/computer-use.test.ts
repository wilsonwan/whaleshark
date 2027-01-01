import { expect, test } from "vite-plus/test";
import { computerUseMethods } from "./computer-use.ts";

test("a process action needs a session and ticket and cannot specify a PID or signal", () => {
  const { params } = computerUseMethods["computer.stopProcess"];
  const input = { session: "one", stopToken: "ticket", action: "interrupt" };
  expect(params.parse(input)).toEqual(input);
  expect(params.parse({ ...input, action: "force" }).action).toBe("force");
  for (const invalid of [
    { pid: 12 },
    { ...input, pid: 12 },
    { ...input, signal: "SIGTERM" },
    { ...input, action: "kill" },
    { ...input, session: "" },
    { ...input, stopToken: "" },
  ]) {
    expect(params.safeParse(invalid).success).toBe(false);
  }
});

test("a single process may use several cores and may have no disk or memory measurement", () => {
  const { result } = computerUseMethods["computer.processes"];
  const row = { pid: 15, id: "15-22", kind: "child", name: "Builder", processor: 201 };
  const reading = { sampledAt: 1200, processes: [row] };
  expect(result.parse(reading)).toEqual(reading);
  expect(result.safeParse({ ...reading, processes: [{ ...row, readBytes: -1 }] }).success).toBe(
    false,
  );
});
