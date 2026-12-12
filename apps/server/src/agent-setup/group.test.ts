import { expect, test, vi } from "vite-plus/test";
import { SetupGroup } from "./group.ts";

test("a new leader or changed member identity cannot receive a delayed group signal", () => {
  const signals = vi.spyOn(process, "kill").mockReturnValue(true);
  try {
    const processes = new Map([
      [123, { group: 123, start: "10" }],
      [124, { group: 123, start: "11" }],
    ]);
    const group = new SetupGroup(
      123,
      (pid) => processes.get(pid),
      () => ["123", "124", "self"],
    );
    processes.set(123, { group: 123, start: "12" });
    group.kill();
    expect(signals).not.toHaveBeenCalled();
    processes.delete(123);
    expect(group.afterExit()).toBe(true);
    expect(group.terminate()).toBe(true);
    expect(signals).toHaveBeenCalledWith(-123, "SIGTERM");
    signals.mockClear();
    processes.set(124, { group: 123, start: "13" });
    group.kill();
    processes.set(124, { group: 125, start: "11" });
    group.kill();
    processes.set(124, { group: 123, start: "11" });
    processes.set(123, { group: 123, start: "14" });
    group.kill();
    expect(signals).not.toHaveBeenCalled();
  } finally {
    signals.mockRestore();
  }
});

test("the group can be ended between the leader's exit and the PTY exit notification", () => {
  const signals = vi.spyOn(process, "kill").mockReturnValue(true);
  try {
    const processes = new Map([
      [123, { group: 123, start: "10" }],
      [124, { group: 123, start: "11" }],
    ]);
    const group = new SetupGroup(
      123,
      (pid) => processes.get(pid),
      () => ["124"],
    );
    processes.delete(123);
    group.kill();
    expect(signals).toHaveBeenCalledWith(-123, "SIGKILL");
    processes.clear();
    signals.mockClear();
    group.kill();
    expect(signals).not.toHaveBeenCalled();
  } finally {
    signals.mockRestore();
  }
});
