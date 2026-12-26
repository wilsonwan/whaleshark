import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import type { DesktopInput, DeviceInput, DeviceQuality } from "@whaleshark/protocol";
import { DesktopControl } from "./desktop-input.ts";
import { desktopPng } from "./desktop-png.ts";
import { openRfb, readRfb, request } from "./rfb.ts";

type DesktopMessage = DesktopInput | DeviceInput | "confirm" | "renew" | "stop" | "release" | "low";

async function watch(
  port: MessagePort,
  { path, quality }: { path: string; quality: DeviceQuality },
) {
  const { socket, initial } = await openRfb(path);
  const control = new DesktopControl((bytes) => socket.write(bytes));
  let current = initial;
  let full = true;
  let changed = false;
  let stopped = false;
  let waiting = false;
  let outstanding = false;
  let timer: NodeJS.Timeout | undefined;
  let nextAt = 0;
  const advance = () => {
    if (waiting || timer || stopped) return;
    const remaining = nextAt - performance.now();
    if (remaining > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        advance();
      }, Math.ceil(remaining));
    } else if (changed) {
      changed = false;
      waiting = true;
      const { width, height } = current;
      const bytes = desktopPng(current);
      nextAt = performance.now() + (quality === "high" ? 67 : 200);
      port.postMessage(
        { width, height, bytes },
        bytes.buffer.byteLength === bytes.length ? [bytes.buffer] : [],
      );
    } else if (!outstanding) {
      outstanding = true;
      request(socket, current, !full);
    }
  };
  port.on("message", (input: DesktopMessage) => {
    if (stopped) return;
    if (input === "stop") {
      stopped = true;
      clearTimeout(timer);
      const clipboard = control.release();
      if (clipboard) port.postMessage(clipboard);
      port.close();
      socket.end();
      setTimeout(() => socket.destroy(), 500).unref();
    } else if (input === "release") control.release();
    else if (input === "low") quality = "low";
    else if (input === "confirm") {
      waiting = false;
      advance();
    } else if (input === "renew") {
      if (outstanding) request(socket, current, false);
      full = true;
      waiting = false;
      advance();
    } else control.act(input, current);
  });
  advance();
  try {
    await readRfb(
      socket,
      initial,
      (photo, different, resized) => {
        if (stopped) return;
        outstanding = false;
        current = photo;
        changed = !resized && (changed || different || full);
        full = resized;
        advance();
      },
      (data, extended) => {
        if (stopped) return;
        const previous = control.clipboard;
        control.cut(data, extended);
        if (previous !== control.clipboard) port.postMessage({ clipboard: control.clipboard });
      },
      () => {
        control.extendedButtons = true;
      },
    );
  } catch (error) {
    if (!stopped) throw error;
  } finally {
    socket.destroy();
    clearTimeout(timer);
    port.close();
  }
}

if (parentPort) void watch(parentPort, workerData as { path: string; quality: DeviceQuality });
