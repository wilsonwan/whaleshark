import type { IPty } from "node-pty";
import { expect, test, vi } from "vite-plus/test";
import { MethodError } from "../method-error.ts";
import { Programs } from "../program.ts";
import { TestClock } from "../test-sessions.ts";
import { HostedTerminal } from "./hosted-terminal.ts";
import * as pty from "./pty.ts";

test.each(["before first output", "after first output", "while running"])(
  "a Windows resize %s preserves the final output and exit status",
  async (timing) => {
    const onData = vi.fn<IPty["onData"]>();
    const onExit = vi.fn<IPty["onExit"]>();
    let ready = false;
    let exited = false;
    const pending: (() => void)[] = [];
    const applySize = vi.fn<(cols: number, rows: number) => void>(() => {
      if (exited) throw new Error("Cannot resize a pty that has already exited");
    });
    const start = vi.spyOn(pty, "startPty").mockReturnValue({
      cols: 80,
      rows: 24,
      onData,
      onExit,
      resize(cols: number, rows: number) {
        if (ready) applySize(cols, rows);
        else pending.push(() => applySize(cols, rows));
      },
      destroy: vi.fn(),
    } as unknown as IPty);
    const system = new Programs(true, {
      isFile: vi.fn(),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const terminal = new HostedTerminal(
      {
        record: {
          id: "t",
          number: 1,
          target: { project: "p" },
          name: "Status",
          command: { name: "Status", line: "git status" },
          title: null,
          folder: "C:\\project",
          startedBy: "user",
          cols: 80,
          rows: 24,
          state: "running",
          offset: 0,
          agentInputAt: null,
          createdAt: 1,
        },
        shell: "C:\\Tools\\pwsh.exe",
        windowsShell: "pwsh",
        env: {},
        clock: new TestClock(),
        onOutput: vi.fn(),
        onChanged: vi.fn(),
      },
      system,
    );
    try {
      if (timing !== "after first output") {
        terminal.resize(90, 25);
        terminal.resize(100, 30);
      }
      exited = timing === "before first output";
      onData.mock.calls[0]![0]("done");
      ready = true;
      for (const resize of pending) resize();
      await Promise.resolve();
      if (timing === "after first output") {
        exited = true;
        terminal.resize(100, 30);
      }
      expect(applySize.mock.calls).toEqual([[100, 30]]);
      if (timing === "while running") {
        applySize.mockImplementationOnce(() => {
          throw new Error("Resize failed");
        });
        expect(() => terminal.resize(120, 40)).toThrow(MethodError);
      }
      expect(terminal.record).toMatchObject({ state: "running", cols: 100, rows: 30 });
      onExit.mock.calls[0]![0]({ exitCode: 17 });
      await new Promise<void>((resolve) => terminal.afterRead(resolve));
      expect(terminal.record).toMatchObject({ state: "exited", exit: { code: 17 } });
      expect(terminal.read(1).lines).toEqual(["done"]);
    } finally {
      start.mockRestore();
      terminal.close();
    }
  },
);
