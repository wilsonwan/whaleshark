import { encodeDevicePicture, encodeDeviceSize, type DevicePicture } from "@whaleshark/protocol";
import {
  session,
  webContents,
  type Session,
  type WebContents,
  type WebContentsView,
} from "electron";
import { isolatedView, restrictPageSession } from "../page-view";

/** Chromium films only for a page of a secure address. No request for it leaves the app. */
const studioUrl = "https://film.invalid/";
const studioPartition = "browser-film";

/** The most samples of a picture at level 4.0 of H.264, which phones play. */
const maxCodedPixels = 8192 * 16 * 16;
const maxLength = 1920;
const maxPixels = 1920 * 1080;
/** Of a picture in one frame, so that other messages get through between two. */
const pieceBytes = 64 * 1024;
/** How long the last pictures may take on their way. */
const finishMs = 4_000;

/** Takes what the film gives, in order. */
export interface FilmLine {
  /** Resolves when there is room for more. */
  send(data: Uint8Array): Promise<void>;
}

export interface PageFilm {
  began: Promise<void>;
  /** Shows none of what comes until it is let go, and then what is there at that moment. */
  hold(isHeld: boolean): void;
  /** Takes no more pictures. Resolves once the last one and an image of it were sent. */
  finish(): Promise<void>;
  /** Ends it at once. */
  close(): void;
}

interface Size {
  width: number;
  height: number;
}

type Taken = { type: "size"; size: Size } | ({ type: "picture" } & DevicePicture);

const coded = (length: number) => Math.ceil(length / 16) * 16;

/**
 * The size in which a page of that size, in pixels of the screen, is filmed at most. It is even, as
 * Chromium films an odd one smaller and blurs it.
 */
export function filmSize({ width, height }: Size): Size {
  let share = Math.min(
    1,
    maxLength / Math.max(width, height),
    Math.sqrt(maxPixels / (width * height)),
  );
  const even = (length: number) => Math.max(2, 2 * Math.ceil(Math.round(length * share) / 2));
  const size = () => ({ width: even(width), height: even(height) });
  while (coded(size().width) * coded(size().height) > maxCodedPixels) share *= 0.99;
  return size();
}

interface Studio {
  begin(): Promise<void>;
  hold(isHeld: boolean): void;
  finish(): Promise<void>;
  /** The next of what was taken, or null after the last. */
  next(): Promise<Taken | null>;
}

/** This function runs only in the studio's page, without module bindings. */
export function studio(most: Size, fixed = false) {
  const codec = "avc1.640028";
  const framerate = 15;
  const bitrate = 2_500_000;
  const fullEveryMs = 10_000;
  /** Past these, a picture is left out, so that a slow computer or connection only gives fewer. */
  const maxEncoding = 2;
  const maxWaiting = 4;
  const imageLength = 1280;
  const imageQuality = 0.8;

  const taken: (Taken | null)[] = [];
  const pending = new Set<Promise<void>>();
  let wake = () => {};
  let failure: Error | undefined;
  let track: MediaStreamTrack | undefined;
  let encoder: VideoEncoder | undefined;
  let size: Size | undefined;
  let isHeld = false;
  let isOver = false;
  let fullAt = -Infinity;
  let latest: VideoFrame | undefined;
  let shown: VideoFrame | undefined;

  function give(next: Taken | null) {
    taken.push(next);
    wake();
  }
  function fail(error: unknown) {
    failure ??= error instanceof Error ? error : new Error("The film failed");
    wake();
  }
  function start(frame: VideoFrame): Size {
    const even = (length: number) => Math.max(2, length - (length % 2));
    size = fixed ? most : { width: even(frame.displayWidth), height: even(frame.displayHeight) };
    encoder = new VideoEncoder({
      output(chunk) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        const time = Math.round(chunk.timestamp / 1000) % 2 ** 32;
        give({ type: "picture", isFull: chunk.type === "key", isImage: false, time, bytes });
      },
      error: fail,
    });
    encoder.addEventListener("dequeue", take);
    encoder.configure({
      codec,
      ...size,
      framerate,
      bitrate,
      latencyMode: "realtime",
      hardwareAcceleration: "prefer-software",
      contentHint: "text",
      avc: { format: "annexb" },
    } as VideoEncoderConfig);
    give({ type: "size", size });
    return size;
  }
  /** The frame at the size of the film, with black around a page that has another shape now. */
  function fitted(frame: VideoFrame, { width, height }: Size, timestamp: number): VideoFrame {
    if (frame.displayWidth === width && frame.displayHeight === height)
      return new VideoFrame(frame, { timestamp });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: false })!;
    const share = Math.min(
      fixed ? Infinity : 1,
      width / (frame.displayWidth & ~1),
      height / (frame.displayHeight & ~1),
    );
    const [w, h] = [frame.displayWidth * share, frame.displayHeight * share];
    const [x, y] = [Math.max(0, width - w) / 2, Math.max(0, height - h) / 2];
    context.drawImage(frame, Math.floor(x), Math.floor(y), w, h);
    return new VideoFrame(canvas, { timestamp });
  }
  function take() {
    if (!latest || isHeld || isOver || failure) return;
    if ((encoder?.encodeQueueSize ?? 0) >= maxEncoding || taken.length >= maxWaiting) return;
    const frame = latest;
    latest = undefined;
    try {
      const isFirst = !size;
      const now = performance.now();
      const picture = fitted(frame, size ?? start(frame), Math.round(now * 1000));
      const keyFrame = now - fullAt >= fullEveryMs;
      if (keyFrame) fullAt = now;
      encoder!.encode(picture, { keyFrame });
      shown?.close();
      shown = picture;
      if (isFirst) later(image());
    } catch (error) {
      fail(error);
    } finally {
      frame.close();
    }
  }
  function later(work: Promise<void>) {
    const done = work.catch(fail).finally(() => pending.delete(done));
    pending.add(done);
  }
  async function image() {
    if (!shown || !size) return;
    const share = fixed ? 1 : Math.min(1, imageLength / Math.max(size.width, size.height));
    const canvas = new OffscreenCanvas(
      Math.round(size.width * share),
      Math.round(size.height * share),
    );
    const context = canvas.getContext("2d", { alpha: false })!;
    context.imageSmoothingQuality = "high";
    context.drawImage(shown, 0, 0, canvas.width, canvas.height);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: imageQuality });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    give({ type: "picture", isFull: true, isImage: true, time: 0, bytes });
  }
  async function follow(frames: ReadableStreamDefaultReader<VideoFrame>) {
    for (;;) {
      const { done, value } = await frames.read();
      if (done || isOver) {
        value?.close();
        if (!isOver) fail(new Error("The page is filmed no more"));
        return;
      }
      latest?.close();
      latest = value;
      take();
    }
  }

  const made: Studio = {
    async begin() {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { max: framerate },
          width: { max: most.width },
          height: { max: most.height },
          cursor: "never",
        } as MediaTrackConstraints,
      });
      track = stream.getVideoTracks()[0]!;
      const { MediaStreamTrackProcessor } = globalThis as unknown as {
        MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => {
          readable: ReadableStream<VideoFrame>;
        };
      };
      const { readable } = new MediaStreamTrackProcessor({ track });
      follow(readable.getReader()).catch(fail);
    },
    hold(held) {
      isHeld = held;
      take();
    },
    async finish() {
      if (isOver) return;
      isOver = true;
      track?.stop();
      latest?.close();
      try {
        await encoder?.flush();
        await Promise.all(pending);
        await image();
      } catch (error) {
        fail(error);
      }
      give(null);
    },
    async next() {
      for (;;) {
        const next = taken.shift();
        if (next !== undefined) {
          take();
          return next;
        }
        if (failure) throw failure;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
  Object.assign(globalThis, { studio: made });
}

/**
 * What each studio films. Electron ends the contents of a view that nothing refers to, so the view
 * stays here as well.
 */
const filmed = new Map<WebContents, { view: WebContentsView; page: WebContents }>();
let studios: Session | undefined;

function studioSession(): Session {
  if (studios) return studios;
  const made = session.fromPartition(studioPartition, { cache: false });
  restrictPageSession(made);
  made.setPermissionCheckHandler((_contents, permission) => permission === "display-capture");
  made.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === "display-capture"),
  );
  made.protocol.handle("https", ({ url }) =>
    url === studioUrl
      ? new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: 404 }),
  );
  made.setDisplayMediaRequestHandler(({ frame }, callback) => {
    const from = frame && webContents.fromFrame(frame);
    const page = from && filmed.get(from)?.page;
    callback(page && !page.isDestroyed() ? { video: page.mainFrame } : null);
  });
  studios = made;
  return made;
}

function framesOf(taken: Taken): Uint8Array[] {
  if (taken.type === "size") return [encodeDeviceSize(taken.size.width, taken.size.height)];
  return encodeDevicePicture(taken, pieceBytes);
}

/**
 * Films a page that is shown, and nothing else of the app. A process of its own takes the pictures
 * and makes them H.264. `failed` is called when it cannot go on.
 */
export function filmPage(
  page: WebContents,
  shown: Size,
  line: FilmLine,
  failed: () => void,
  fixed = false,
): PageFilm {
  const view = isolatedView(studioSession());
  const contents = view.webContents;
  contents.setBackgroundThrottling(false);
  filmed.set(contents, { view, page });
  let isHeld = false;
  let isEnding = false;
  let sent: Promise<void> | undefined;
  const gone = new Promise<never>((_resolve, reject) => {
    const stop = () => reject(new Error("The film ended"));
    contents.once("render-process-gone", stop);
    contents.once("destroyed", stop);
  });
  gone.catch(() => {});
  const run = <T>(code: string): Promise<T> =>
    Promise.race([contents.executeJavaScript(code) as Promise<T>, gone]);
  const hold = () => run(`studio.hold(${isHeld})`);
  const close = () => {
    isEnding = true;
    filmed.delete(contents);
    if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
  };
  async function sendAll() {
    for (;;) {
      const taken = await run<Taken | null>("studio.next()");
      if (!taken) return;
      for (const data of framesOf(taken)) await line.send(data);
    }
  }
  async function begin() {
    try {
      await Promise.race([contents.loadURL(studioUrl), gone]);
      await run(`(${studio.toString()})(${JSON.stringify(filmSize(shown))}, ${fixed})`);
      await hold();
      await run("studio.begin()");
    } catch (error) {
      close();
      throw error;
    }
    sent = sendAll();
    sent.catch(() => {
      if (!isEnding) failed();
    });
  }
  return {
    began: begin(),
    hold(held) {
      if (held === isHeld || isEnding) return;
      isHeld = held;
      hold().catch(() => {});
    },
    async finish() {
      if (isEnding) return;
      if (!sent) return close();
      isEnding = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, finishMs);
      });
      const all = run("studio.finish()").then(() => sent);
      await Promise.race([all.catch(() => {}), late]);
      clearTimeout(timer);
      close();
    },
    close,
  };
}
