import { maxTerminalFrameBytes, type Terminal } from "@whaleshark/protocol";
import type { Frame, Size, Snapshot } from "./source";

export interface Drawing {
  reset(size: Size): void;
  write(bytes: Uint8Array, done: () => void): void;
  ready(): void;
  fail(message: string): void;
}

export function output(drawing: Drawing, latest: () => Terminal) {
  let queue: Uint8Array[] = [];
  let bytes = 0;
  let generation = 0;
  let attached = false;
  let writing = false;
  let remaining = 0;
  let offset = 0;
  let replacement: Snapshot | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    stopped = true;
    generation++;
    queue = [];
    clearTimeout(timer);
  }
  function fail() {
    stop();
    drawing.fail("Terminal output was interrupted. Reattach to get the current screen.");
  }
  function deadline() {
    clearTimeout(timer);
    if (remaining) timer = setTimeout(fail, 30_000);
  }
  function drain() {
    if (stopped || writing || !attached || !queue.length) return;
    const current = generation;
    const frame = queue[0]!;
    const count = remaining ? Math.min(remaining, frame.length) : frame.length;
    writing = true;
    drawing.write(frame.subarray(0, count), () => {
      if (current !== generation) return;
      writing = false;
      bytes -= count;
      if (count === frame.length) queue.shift();
      else queue[0] = frame.subarray(count);
      if (remaining) {
        remaining -= count;
        deadline();
        if (!remaining) drawing.ready();
      } else offset += count;
      drain();
    });
  }
  function start(snapshot: Snapshot, size: Size) {
    remaining = snapshot.snapshotBytes;
    offset = snapshot.offset;
    deadline();
    drawing.reset(size);
    if (!remaining) drawing.ready();
    drain();
  }
  return {
    stop,
    begin(reply: Snapshot & { terminal: Terminal }) {
      if (stopped) return;
      attached = true;
      start(replacement ?? reply, replacement ? latest() : reply.terminal);
    },
    receive(frame: Frame) {
      if (stopped) return;
      if (frame === null) return fail();
      if (!(frame instanceof Uint8Array)) {
        generation++;
        writing = false;
        queue = [];
        bytes = 0;
        replacement = frame;
        if (attached) start(frame, latest());
        return;
      }
      if (
        !frame.length ||
        frame.length > maxTerminalFrameBytes ||
        queue.length >= 1000 ||
        bytes + frame.length > 8 * 1024 * 1024
      )
        return fail();
      queue.push(frame);
      bytes += frame.length;
      drain();
    },
    get offset() {
      return offset;
    },
  };
}
