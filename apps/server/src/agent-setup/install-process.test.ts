import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { TestJobs } from "../test-jobs.ts";
import { TestClock } from "../test-sessions.ts";
import { InstallProcess } from "./install-process.ts";

function start() {
  const jobs = new TestJobs();
  const clock = new TestClock();
  const out = new PassThrough();
  const errors = new PassThrough();
  let close = (_code: number) => {};
  jobs.launch = () => ({
    stdout: out,
    stderr: errors,
    once: (_event, callback) => {
      close = callback;
    },
  });
  const text: string[] = [];
  const onEnd = vi.fn();
  const install = new InstallProcess(
    {
      id: "run",
      command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      args: ["-Command", "irm https://example.org/install.ps1 | iex"],
      env: { PATH: "C:\\Windows" },
      cwd: "C:\\Users\\me",
      clock,
      onText: (part) => text.push(part),
      onEnd,
    },
    jobs.system(clock),
  );
  const end = (code: number) => {
    out.end();
    errors.end();
    close(code);
  };
  return { jobs, clock, out, text, onEnd, install, end };
}

test("on Windows an install starts in a job of its own, with its id and without input", async () => {
  const { jobs, clock, out, text, onEnd, end } = start();
  const [started] = jobs.starts;
  expect(started!.command).toMatch(/powershell\.exe$/);
  expect(started!.options.env).toMatchObject({ WHALESHARK_SETUP: "run", PATH: "C:\\Windows" });
  expect(started!.options.stdio).toEqual(["ignore", "pipe", "pipe"]);
  expect(started!.pipes[0]).toBeNull();
  out.write("Installing\n");
  await vi.waitFor(() => expect(text.join("")).toBe("Installing\n"));
  end(0);
  await vi.waitFor(() => {
    clock.advance(200);
    expect(onEnd).toHaveBeenCalledWith(0);
  });
  expect(jobs.jobs.size).toBe(1);
});

test("on Windows stopping an install ends everything it started", async () => {
  const { jobs, clock, onEnd, install } = start();
  await Promise.resolve();
  jobs.join(100, 200);
  install.stop();
  expect(install.outcome).toBe("stopped");
  await vi.waitFor(() => {
    clock.advance(1000);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
  expect(jobs.killed).toHaveLength(1);
  expect(jobs.exits.has(200)).toBe(true);
});

test("on Windows an install that still runs is not taken for one that stands still", async () => {
  const { clock, onEnd, install } = start();
  await Promise.resolve();
  clock.advance(10 * 60_000);
  expect(install.outcome).toBeUndefined();
  clock.advance(21 * 60_000);
  expect(install.outcome).toBe("timed-out");
  await vi.waitFor(() => {
    clock.advance(1000);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});
