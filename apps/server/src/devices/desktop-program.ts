import { parentPort, workerData, type MessagePort } from "node:worker_threads";
import type { DesktopInput, DeviceInput, DeviceQuality } from "@whaleshark/protocol";
import { DesktopControl } from "./desktop-input.ts";
import { desktopPng } from "./desktop-png.ts";
import {
  DesktopVideo,
  linesFor,
  maxLines,
  videoEncoders,
  videoPictureMs,
  videoSize,
} from "./desktop-video.ts";
import { openRfb, readRfb, request } from "./rfb.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

type DesktopMessage =
  | DesktopInput
  | DeviceInput
  | ({ type: "shown" } & ScreenSize)
  | { type: "paste"; text: string }
  | "confirm"
  | "renew"
  | "stop"
  | "release"
  | "low";

/** The last pictures of a movement are rough. The same photo again makes them sharp. */
const restMs = 250;
const maxSharpened = 3;
const maxFailures = 3;

export interface DesktopWork {
  path: string;
  quality: DeviceQuality;
  /** The file of ffmpeg. Without it each picture is an image file. */
  encoder?: string | undefined;
}

async function watch(port: MessagePort, { path, quality, encoder: program }: DesktopWork) {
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
  const encoders = [...videoEncoders];
  let video: DesktopVideo | undefined;
  let lines = maxLines;
  let filmed = "";
  let failures = 0;
  let sharpened = 0;
  let restTimer: NodeJS.Timeout | undefined;
  const videoQuality = () => (quality === "high" ? "high" : "low");
  const endVideo = () => {
    video?.stop();
    video = undefined;
  };
  const encode = (file: string, encoder: (typeof videoEncoders)[number]) => {
    const { width, height, pixels } = current;
    if (filmed !== `${width}x${height}`) endVideo();
    filmed = `${width}x${height}`;
    const size = videoSize(current, lines);
    video ??= new DesktopVideo({
      program: file,
      encoder,
      quality: videoQuality(),
      size: current,
      videoSize: size,
      picture: ({ isFull, bytes }) => {
        const screen = size.width < width && { screen: { width, height } };
        port.postMessage({ ...size, ...screen, isFull, isImage: false, bytes });
        advance();
      },
      failed: (hadPictures) => {
        video = undefined;
        if (!hadPictures) encoders.shift();
        if (++failures === maxFailures) encoders.length = 0;
        waiting = false;
        changed = true;
        advance();
      },
    });
    video.encode(pixels);
    clearTimeout(restTimer);
    restTimer = setTimeout(() => {
      if (sharpened === maxSharpened) return;
      sharpened++;
      changed = true;
      advance();
    }, restMs);
  };
  const advance = () => {
    if (waiting || video?.isBusy || stopped) return;
    if (changed) {
      changed = false;
      waiting = true;
      const encoder = encoders[0];
      if (program && encoder) return encode(program, encoder);
      const { width, height } = current;
      const bytes = desktopPng(current);
      nextAt = performance.now() + (quality === "low" ? 200 : 67);
      port.postMessage(
        { width, height, isFull: true, isImage: true, bytes },
        bytes.buffer.byteLength === bytes.length ? [bytes.buffer] : [],
      );
      return;
    }
    if (outstanding || timer) return;
    const remaining = nextAt - performance.now();
    if (remaining > 0) {
      timer = setTimeout(() => {
        timer = undefined;
        advance();
      }, Math.ceil(remaining));
      return;
    }
    outstanding = true;
    // The time to read and encode a picture is part of its turn, not added to it.
    if (program && encoders.length)
      nextAt = Math.max(nextAt + videoPictureMs(videoQuality()), performance.now());
    request(socket, current, !full);
  };
  port.on("message", (input: DesktopMessage) => {
    if (stopped) return;
    if (input === "stop") {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(restTimer);
      endVideo();
      const clipboard = control.release();
      if (clipboard) port.postMessage(clipboard);
      port.close();
      socket.end();
      setTimeout(() => socket.destroy(), 500).unref();
    } else if (input === "release") control.release();
    else if (input === "low") {
      if (quality === "low") return;
      quality = "low";
      if (video?.isBusy) {
        // Its picture never comes, so nobody would ask for the next one.
        waiting = false;
        changed = true;
      }
      endVideo();
      advance();
    } else if (input === "confirm") {
      waiting = false;
      advance();
    } else if (input === "renew") {
      waiting = false;
      if (video) {
        endVideo();
        changed = true;
      } else {
        if (outstanding) request(socket, current, false);
        full = true;
      }
      advance();
    } else if (input.type === "shown") {
      const before = videoSize(current, lines);
      lines = linesFor(input);
      if (!video || videoSize(current, lines).width === before.width) return;
      // The picture of an encoder that ends never comes, so nobody would ask for the next one.
      if (video.isBusy) waiting = false;
      endVideo();
      sharpened = 0;
      changed = true;
      advance();
    } else if (input.type === "paste")
      control.act({ ...input, done: (sent) => port.postMessage(sent) }, current);
    else control.act(input, current);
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
        if (different || resized) sharpened = 0;
        if (resized) clearTimeout(restTimer);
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
    clearTimeout(restTimer);
    endVideo();
    port.close();
  }
}

if (parentPort) void watch(parentPort, workerData as DesktopWork);
