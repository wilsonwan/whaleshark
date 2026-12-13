import { read, socketEndpoint } from "./endpoint";
import type { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import { type ClientConnection, type StreamResult } from "@whaleshark/protocol";
import { controlFor, launcherFor, stopChild, type sshCarrier } from "../ssh/carrier";
import { forcedOptions, sshSpawnOptions } from "../ssh/command";
import { checkEntry, sshHost } from "../ssh/entry";

export type StreamStatus = StreamResult | "reset";
export interface Stream {
  socket: Socket;
  machine: string;
  session: string;
  remote: number;
  signal: AbortSignal;
  current: () => boolean;
  report: (status: StreamStatus) => void;
}

export async function appStream(client: ClientConnection, stream: Stream) {
  const { socket, signal, current, report } = stream;
  let finish!: () => void;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const reset = () => handle.reset();
  const endpoint = socketEndpoint(socket, current, reset, finish);
  const handle = client.openPortForward(stream.session, stream.remote, endpoint);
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

function relay(source: Readable, destination: Writable, live: () => boolean, stop: () => void) {
  function next() {
    if (!live()) return stop();
    read(source, 64 * 1024, (data) => {
      if (!live()) return stop();
      if (data === null) destination.end();
      else destination.write(data, (error) => (error ? stop() : next()));
    });
  }
  next();
}

export async function sshStream(setup: ReturnType<typeof sshCarrier>["setup"], stream: Stream) {
  const { socket, remote, signal, current, report } = stream;
  const deadline = Date.now() + 10_000;
  const timeout = setTimeout(() => {
    if (current()) report("timed_out");
    socket.destroy();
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
        "127.0.0.1:" + remote,
        "--",
        sshHost(entry.entry.host),
      ];
      const child = deps.spawn(program, args, sshSpawnOptions(deps.env, undefined, deps.platform));
      closed = deps.trackForward(child);
      clearTimeout(timeout);
      const stop = () => {
        socket.destroy();
        stopChild(child);
      };
      const fail = () => {
        if (current() && !socket.destroyed) report("connect_failed");
        stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      socket.once("close", stop);
      child.once("error", fail);
      child.once("close", (code) => {
        signal.removeEventListener("abort", stop);
        socket.off("close", stop);
        if (code !== 0) fail();
        else socket.end();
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
      stdout.once("readable", () => {
        if (live()) report("ok");
      });
      relay(socket, stdin, live, stop);
      relay(stdout, socket, live, stop);
    });
    if (!closed && !socket.destroyed && current()) report("connect_failed");
  } finally {
    clearTimeout(timeout);
    if (!closed) socket.destroy();
    await closed;
  }
}
