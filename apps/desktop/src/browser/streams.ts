import { read, socketEndpoint } from "./endpoint";
import type { Socket } from "node:net";
import {
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  type Readable,
  type Writable,
} from "node:stream";
import type { ForwardEndpoint, ForwardHandle, StreamResult } from "@whaleshark/protocol";
import { controlFor, launcherFor, stopChild, type sshCarrier } from "../ssh/carrier";
import { forcedOptions, sshSpawnOptions } from "../ssh/command";
import { checkEntry, sshHost } from "../ssh/entry";

export type StreamStatus = StreamResult | "reset";
export interface Stream {
  socket: Socket;
  machine: string;
  session: string;
  remote: number;
  ipv6?: boolean;
  agentPreview: boolean;
  signal: AbortSignal;
  current: () => boolean;
  report: (status: StreamStatus) => void;
}

export async function appStream(
  open: (endpoint: ForwardEndpoint) => ForwardHandle,
  stream: Pick<Stream, "socket" | "signal" | "current" | "report">,
) {
  const { socket, signal, current, report } = stream;
  let finish!: () => void;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const reset = () => handle.reset();
  const endpoint = socketEndpoint(socket, current, reset, finish);
  const handle = open(endpoint);
  const timeout = setTimeout(() => {
    if (current()) report("timed_out");
    reset();
  }, 15_000);
  signal.addEventListener("abort", reset, { once: true });
  socket.once("error", reset);
  socket.once("close", () => {
    if (!socket.readableEnded || !socket.writableFinished) reset();
  });
  const result = await handle.result;
  clearTimeout(timeout);
  if (current() && result !== "reset") report(result);
  else if (!current()) reset();
  await closed;
  signal.removeEventListener("abort", reset);
}

function relay(
  source: Readable,
  destination: Writable,
  live: () => boolean,
  stop: () => void,
  firstWrite: () => void,
  waitForExitIfEmpty = false,
) {
  let written = false;
  function next() {
    if (!live()) return stop();
    read(source, undefined, (data) => {
      if (!live()) return stop();
      if (data === null) {
        if (written || !waitForExitIfEmpty) destination.end();
        return;
      }
      if (data.length > 64 * 1024) return stop();
      destination.write(data, (error) => {
        if (error || !live()) return stop();
        if (!written) {
          written = true;
          firstWrite();
        }
        next();
      });
    });
  }
  next();
}

// Node creates the child pipes synchronously with the default high water mark.
// A zero mark prevents read-ahead while the previous 64 KiB write is pending.
function withoutReadAhead<T>(spawn: () => T) {
  const previous = getDefaultHighWaterMark(false);
  setDefaultHighWaterMark(false, 0);
  try {
    return spawn();
  } finally {
    setDefaultHighWaterMark(false, previous);
  }
}

export async function sshStream(setup: ReturnType<typeof sshCarrier>["setup"], stream: Stream) {
  const { socket, remote, signal, current, report } = stream;
  const deadline = Date.now() + 10_000;
  let cancel: (() => void) | undefined;
  const timeout = setTimeout(() => {
    if (current() && !socket.destroyed) report("timed_out");
    if (cancel) cancel();
    else socket.destroy();
  }, 10_000);
  let closed: Promise<void> | undefined;
  try {
    await setup(async (deps, master) => {
      const ready = () => current() && !socket.destroyed && deps.live?.() && Date.now() < deadline;
      if (!master || !ready() || !deps.trackForward) return;
      const check = await deps.openssh();
      if (!check.ok || !ready()) return;
      const launcher = await launcherFor(deps);
      if (!ready()) return;
      const entry = checkEntry(deps.entry(), [], undefined, deps.platform);
      if (!entry.ok || entry.entry.id !== stream.machine) return;
      const control = controlFor(deps, entry.entry.id);
      if (!control.ok || !control.path) return;
      const [program, ...args] = [
        ...launcher,
        check.program ?? "ssh",
        "-F",
        "none",
        ...forcedOptions(control.path, false, true),
        "-W",
        (stream.ipv6 ? "[::1]:" : "127.0.0.1:") + remote,
        "--",
        sshHost(entry.entry.host),
      ];
      const child = withoutReadAhead(() =>
        deps.spawn(program, args, sshSpawnOptions(deps.env, undefined, deps.platform)),
      );
      closed = deps.trackForward(child);
      const stop = () => {
        clearTimeout(timeout);
        socket.destroy();
        stopChild(child);
      };
      cancel = stop;
      let connected = false;
      const success = () => {
        clearTimeout(timeout);
        if (!connected && current() && !socket.destroyed) report("ok");
        connected = true;
      };
      const fail = () => {
        if (!connected && current() && !socket.destroyed) report("connect_failed");
        stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      socket.once("close", stop);
      child.once("error", fail);
      child.once("close", (code) => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", stop);
        socket.off("close", stop);
        if (code !== 0) return fail();
        success();
        socket.destroySoon();
      });
      const { stdin, stdout, stderr } = child;
      if (!stdin || !stdout || !stderr) return fail();
      for (const pipe of [stdin, stdout, stderr]) pipe.on("error", fail);
      let bytes = 0;
      stderr.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes >= 4096) fail();
      });
      const live = () => !!deps.live?.() && current() && !socket.destroyed;
      relay(socket, stdin, live, stop, () => clearTimeout(timeout));
      // An empty SSH output pipe can precede either a clean exit or a refused connection.
      relay(stdout, socket, live, stop, success, stream.agentPreview);
    });
    if (!closed && !socket.destroyed && current()) report("connect_failed");
  } finally {
    if (!closed) {
      clearTimeout(timeout);
      socket.destroy();
    }
    await closed;
  }
}
