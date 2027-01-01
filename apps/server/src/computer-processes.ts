import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, readlinkSync, statSync } from "node:fs";
import { basename } from "node:path";
import { computerProcessesFeature, errorCode, type ComputerProcesses } from "@whaleshark/protocol";
import type { Counters, counterReader } from "./computer-counters.ts";
import { processRows } from "./computer-use.ts";
import { MethodError } from "./method-error.ts";
import type { Call, Handlers } from "./methods.ts";
import type { PortLaunch, PortLaunches } from "./port-launches.ts";
import { readProcess } from "./process-stat.ts";
import { confirmProcessEnded } from "./session-ports.ts";

interface Options {
  agents(): Iterable<[number | string, string]>;
  shells(): Iterable<[number | string, string]>;
  checkControl(session: string): void;
  launches: PortLaunches;
  read: ReturnType<typeof counterReader>;
  windows: boolean;
}
function requireFeature(features?: readonly string[]) {
  if (!features?.includes(computerProcessesFeature))
    throw new MethodError(errorCode.unsupported, "Update the app to see processes.");
}
function stillOwned(
  launches: PortLaunches,
  pid: number,
  start: string,
  launch: PortLaunch,
  name: string,
) {
  const dir = "/proc/" + pid;
  try {
    return (
      pid > 1 &&
      pid !== process.pid &&
      pid !== process.ppid &&
      statSync(dir).uid === process.getuid?.() &&
      launches.identify(readFileSync(dir + "/environ", "latin1")) === launch &&
      basename(readlinkSync(dir + "/exe")) === name &&
      readProcess(pid)?.start === start
    );
  } catch {
    return false;
  }
}

export function processHandlers(options: Options) {
  const key = randomBytes(32);
  type View = {
    previous?: Counters;
    last?: number;
    pending?: Promise<ComputerProcesses>;
  };
  const views = new WeakMap<Call["transfers"], View>();
  let pending: Promise<Counters> | undefined;
  const stopping = new Set<string>();
  function ticket(pid: number, start: number, name: string, launch: PortLaunch) {
    if (
      options.windows ||
      process.platform !== "linux" ||
      pid === process.ppid ||
      /whaleshark|^electron$/i.test(name)
    )
      return;
    try {
      options.checkControl(launch.session);
    } catch (error) {
      if (error instanceof MethodError) return;
      throw error;
    }
    return createHmac("sha256", key)
      .update(JSON.stringify([pid, start, name, launch.session, launch.mark]))
      .digest("base64url");
  }
  function read(previous?: Counters) {
    return options.read(true, new Map([...options.agents(), ...options.shells()]), previous);
  }
  async function sample(view?: View) {
    const counters = await (view
      ? (pending ??= read(view.previous).finally(() => {
          pending = undefined;
        }))
      : read());
    const time = performance.now();
    const sampledAt = Date.now();
    const processes = processRows(
      counters,
      view?.previous,
      time - (view?.last ?? -Infinity),
      new Map(options.agents()),
      new Map(options.shells()),
      ticket,
    );
    if (!processes)
      throw new MethodError(errorCode.internal, "Could not read processes. Try again.");
    if (view) {
      view.previous = counters;
      view.last = time;
    }
    return { result: { sampledAt, speedLimit: counters.speedLimit, processes }, counters };
  }
  return {
    "computer.processes": (_params, call: Pick<Call, "features" | "transfers">) => {
      requireFeature(call.features);
      const view: View = views.get(call.transfers) ?? {};
      views.set(call.transfers, view);
      return (view.pending ??= sample(view)
        .then(({ result }) => result)
        .finally(() => {
          delete view.pending;
        }));
    },
    "computer.stopProcess": async (
      { session, stopToken, action },
      call: Pick<Call, "features">,
    ) => {
      requireFeature(call.features);
      if (action !== "interrupt" && action !== "force")
        throw new MethodError(errorCode.invalidParams, "Choose Interrupt or Force stop.");
      if (options.windows || process.platform !== "linux")
        throw new MethodError(errorCode.unsupported, "Stopping processes requires Linux.");
      options.checkControl(session);
      if (stopping.has(stopToken))
        throw new MethodError(errorCode.busy, "This program is already stopping.");
      stopping.add(stopToken);
      try {
        const { result, counters } = await sample();
        const row = result.processes.find(
          (p) => p.session === session && p.stopToken === stopToken,
        );
        const current = row && counters.processes?.get(row.pid);
        options.checkControl(session);
        if (
          !row ||
          !current?.launch ||
          !current.name ||
          !stillOwned(
            options.launches,
            row.pid,
            String(current.start),
            current.launch,
            current.name,
          )
        )
          throw new MethodError(
            errorCode.changed,
            "The process changed. Check the refreshed list.",
          );
        try {
          process.kill(row.pid, action === "interrupt" ? "SIGINT" : "SIGKILL");
        } catch {
          throw new MethodError(errorCode.notAllowed, "Could not signal this program.");
        }
        await confirmProcessEnded("/proc", row.pid, String(current.start));
        return {};
      } finally {
        stopping.delete(stopToken);
      }
    },
  } satisfies Pick<Handlers, "computer.processes" | "computer.stopProcess">;
}
