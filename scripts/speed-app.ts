import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { readRecording } from "../apps/server/src/record/ask/recording.ts";
import {
  killStartedServers,
  temporaryFolder,
  withTimeout,
} from "../apps/server/src/test-support.ts";
import { signalTo } from "./clean-end.ts";
import { checkDisplay, electronPath, onDisplay } from "./electron-process.ts";
import type { LargeProject } from "./large-project.ts";
import {
  placeOf,
  sizeOf,
  timed,
  timeKey,
  timePress,
  touched,
  watchChanges,
} from "./speed-app-page.ts";
import { lined, median, runs, type Times } from "./speed-comparison.ts";
import { Page } from "./speed-page.ts";
import { copyOf, makeBusy } from "./speed-project.ts";
import { startServer, stopServer, waitMs } from "./speed-support.ts";

const size = { width: 1400, height: 900 };
const timesOpened = 5;
const letters = "abcdefghijklmnopqrst";
const letterEveryMs = 250;
const settleMs = 1000;
const quietMs = 10_000;

const projectRow = 'nav[aria-label="Projects"] button';
const pane = 'aside[aria-label="Project pane"]';
const threadRow = `${pane} button[data-thread]`;
const threadArrow = `${pane} [aria-label^="Back to the threads"]`;
const otherRow = "button";
const chatField = `body:has(${pane}) main textarea[aria-label="Message"]`;
const threadField = `${pane} textarea[aria-label="Reply in the thread"]`;

/** What changed or was read in the seconds without a key, by its name. */
export type Touched = Readonly<Record<string, number>>;

export interface AppPlay {
  times: Times;
  touched: Touched;
}

/** Why the desktop app cannot be timed here, if it cannot. */
export function whyNoApp(checkout: string, platform = process.platform): string | undefined {
  if (platform !== "linux") return "--app times the desktop app only on Linux.";
  const built = ["apps/desktop/dist/main.cjs", "apps/web/dist/index.html"];
  return built.every((path) => existsSync(join(checkout, path)))
    ? undefined
    : "The desktop app is not built here. Run pnpm build first.";
}

export function touchedText(all: readonly Touched[]): string {
  return [
    ...lined([
      ["in the 10 seconds without a key", "usually"],
      ...Object.keys(all[0] ?? {}).map((name) => [
        name,
        String(median(all.map((one) => one[name]!))),
      ]),
    ]),
    "",
    `The middle of ${runs(all.length)}. The first two count what changed in the page, not what React worked out`,
    "without changing anything there.",
  ].join("\n");
}

function environment(root: string): NodeJS.ProcessEnv {
  const home = join(root, "app-home");
  mkdirSync(home, { mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XAUTHORITY: process.env.XAUTHORITY ?? join(homedir(), ".Xauthority"),
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_STATE_HOME: join(home, "state"),
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    TMPDIR: root,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

interface RunningApp {
  page: Page;
  stop: () => Promise<void>;
}

/** Ends a program that runs in a process group of its own, with all that it started. */
async function endGroup(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return;
  if (child.exitCode === null && child.signalCode === null) {
    const closed = new Promise((resolve) => child.once("close", resolve));
    signalTo(-child.pid, "SIGTERM");
    await Promise.race([closed, sleep(5000, undefined, { ref: false })]);
  }
  signalTo(-child.pid, "SIGKILL");
}

/**
 * Without vsync, the page draws 60 times a second also while its window is covered or the screen is
 * off. The window system would hold its frames back for up to a second then.
 */
const steadyFrames = [
  "--disable-gpu-vsync",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
];

/**
 * The port that Chromium names once it listens. It stands in the error output, which some versions
 * of `xvfb-run` send to the normal output.
 */
export function debuggingPort(app: ChildProcessByStdio<null, Readable, Readable>): Promise<number> {
  return new Promise((resolve, reject) => {
    const logs = ["", ""];
    for (const [index, output] of [app.stdout, app.stderr].entries())
      output.setEncoding("utf8").on("data", (chunk: string) => {
        logs[index] += chunk;
        const port = /^DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//m.exec(logs[index]!)?.[1];
        if (port !== undefined) resolve(Number(port));
      });
    app.once("error", reject);
    app.once("close", () => reject(new Error(`The app ended by itself:\n${logs.join("")}`)));
  });
}

async function startApp(checkout: string, root: string, dataDir: string): Promise<RunningApp> {
  const display = checkDisplay(process.env);
  const [command, args] = onDisplay(
    electronPath(),
    [
      ...display.args,
      join(checkout, "apps/desktop"),
      "--remote-debugging-port=0",
      "--force-device-scale-factor=1",
      ...steadyFrames,
      `--window-place=40,40,${size.width},${size.height},normal`,
      `--data-dir=${dataDir}`,
    ],
    display,
    "1600x1000",
  );
  const child = spawn(command, args, {
    detached: true,
    env: environment(root),
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const port = await withTimeout(debuggingPort(child), waitMs, "the app to start");
    const page = await Page.open(port, "/index.html");
    const stop = async () => {
      page.close();
      await endGroup(child);
    };
    return { page, stop };
  } catch (error) {
    await endGroup(child);
    throw error;
  }
}

/** The calls of `missions.get` that the app made in this time, in milliseconds since 1970. */
function readsIn(dataDir: string, from: number, to: number): number {
  const spans = readRecording(dataDir, process.getuid!())?.spans ?? [];
  return spans.filter(
    ({ operation, start, attributes }) =>
      operation === "call" &&
      attributes["whaleshark.method"] === "missions.get" &&
      attributes["whaleshark.app"] === "whaleshark-desktop" &&
      start >= from &&
      start < to,
  ).length;
}

async function busySeconds(page: Page): Promise<number> {
  const { metrics } = (await page.send("Performance.getMetrics")) as {
    metrics: { name: string; value: number }[];
  };
  return metrics.find(({ name }) => name === "TaskDuration")!.value;
}

/** Times the built desktop app once, with a copy of the project on a real server. */
export async function playApp(checkout: string, project: LargeProject): Promise<AppPlay> {
  const { path: root, remove } = await temporaryFolder();
  let app: RunningApp | undefined;
  try {
    const computer = copyOf(project, root);
    const server = await startServer(
      checkout,
      "sessions",
      computer,
      {},
      "scripts/speed-app-server.ts",
    );
    app = await startApp(checkout, root, computer.dataDir);
    const { page } = app;
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await page.send("Performance.enable");
    const drawn = await page.run(sizeOf, undefined);
    if (drawn.width !== size.width || drawn.height !== size.height)
      await page.send("Emulation.setDeviceMetricsOverride", {
        ...size,
        deviceScaleFactor: 1,
        mobile: false,
      });

    const press = async (selector: string, words = "") =>
      page.press(await page.run(placeOf, { selector, words }));
    const open = async (selector: string, words: string, last: number, rows = 0) => {
      const place = await page.run(placeOf, { selector, words });
      await page.run(timePress, { last, rows, inside: selector === threadRow ? pane : "main" });
      await page.press(place);
      return page.run(timed, undefined);
    };
    const { parts, chat, partItems } = project.size;
    const rows = 2 + parts.working + parts.checking + parts.next;
    const openProject = () => open(projectRow, project.title, chat, rows);
    const openThread = (index: number) =>
      open(threadRow, project.titles.working[index]!, partItems);
    const typeIn = async (field: string) => {
      await press(field);
      const keys: number[] = [];
      for (const letter of letters) {
        const next = performance.now() + letterEveryMs;
        await page.run(timeKey, { field });
        await page.type(letter);
        keys.push(await page.run(timed, undefined));
        await sleep(Math.max(0, next - performance.now()));
      }
      return median(keys);
    };
    const first = await openProject();
    const again: number[] = [];
    const part: number[] = [];
    for (let time = 0; time < timesOpened; time++) {
      await open(otherRow, project.others[time]!, 2);
      again.push(await openProject());
      part.push(await openThread(time));
      await press(threadArrow);
    }

    await makeBusy(computer, project);
    await press(projectRow, project.title);
    await press(chatField);
    await sleep(settleMs);
    await page.run(watchChanges, undefined);
    const before = await busySeconds(page);
    const from = Date.now();
    await sleep(quietMs);
    const work = ((await busySeconds(page)) - before) * 1000;
    const to = Date.now();
    const { messages, rows: changed } = await page.run(touched, undefined);
    const chatKey = await typeIn(chatField);
    await openThread(0);
    const threadKey = await typeIn(threadField);
    const besideKey = await typeIn(chatField);
    await app.stop();
    await stopServer(server);
    return {
      times: {
        "open the project, first time": first,
        "open the project again": median(again),
        "open a part": median(part),
        "a key in the message box, while 16 work": chatKey,
        "a key in the message box of the thread, while 16 work": threadKey,
        "a key in the message box beside a thread, while 16 work": besideKey,
        "work of the page in 10 busy seconds": work,
      },
      touched: {
        "messages changed in the chat": messages,
        "rows changed in the project pane": changed,
        "times the project was read": readsIn(computer.dataDir, from, to),
      },
    };
  } finally {
    await app?.stop();
    killStartedServers();
    await remove();
  }
}
