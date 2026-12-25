import {
  maxPageErrorLength,
  maxPageErrors,
  maxPictureBytes,
  replyCut,
  type PageError,
  type VisualCheckParams,
  type VisualCheckResult,
  type VisualStyle,
} from "@whaleshark/protocol";
import { nativeImage, type NativeImage, type WebContents } from "electron";
import type { PageHealth } from "./page-health";
import {
  inAppWorld,
  replyStyle,
  showScheme,
  styledPage,
  unseenView,
  type preparePages,
} from "./page-view";

export type DrawVisual = (
  html: string,
  wanted: Pick<VisualCheckParams, "width" | "pictureHeight" | "scheme">,
  signal: AbortSignal,
) => Promise<VisualCheckResult>;

type Pages = Awaited<ReturnType<typeof preparePages>>;
type Fault = Exclude<VisualCheckResult["state"], "drawn">;

/** How long a page gets from its start to the end of its picture, in milliseconds. */
const drawMs = 6000;
/** How long a page gets after it loaded, for what it draws or moves at its start. */
const settleMs = 1000;
/** How long to wait before asking again whether a page has its size, in milliseconds. */
const sizeEveryMs = 10;
/** In CSS pixels. */
const maxPagePixels = 1_000_000;
/** JPEG qualities, tried until the picture is small enough. */
const qualities = [80, 50, 25];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bound = (text: string) =>
  Array.from(text.slice(0, 2 * maxPageErrorLength).replace(/\p{Cs}/gu, ""))
    .slice(0, maxPageErrorLength)
    .join("");

/** Draws visuals out of sight, one at a time, with the protections and the style of a shown one. */
export class PageDrawing {
  #pages: () => Promise<Pages>;
  #style: (scheme?: VisualStyle["scheme"]) => VisualStyle | undefined;
  #health: Pick<PageHealth, "watch">;
  #last: Promise<unknown> = Promise.resolve();
  /** Holds the view too: Electron ends a page once nothing holds its view any more. */
  #drawn: { unseen: ReturnType<typeof unseenView>; stop: () => void } | undefined;

  constructor(
    pages: () => Promise<Pages>,
    style: (scheme?: VisualStyle["scheme"]) => VisualStyle | undefined,
    health: Pick<PageHealth, "watch">,
  ) {
    this.#pages = pages;
    this.#style = style;
    this.#health = health;
  }

  draw: DrawVisual = (html, wanted, signal) => {
    const drawn = this.#last.then(async () => {
      signal.throwIfAborted();
      const pages = await this.#pages();
      const style = this.#style(wanted.scheme);
      if (!style) throw new Error("The app has no style for a visual yet.");
      signal.throwIfAborted();
      return this.#draw(pages, html, style, wanted, signal);
    });
    this.#last = drawn.catch(() => {});
    return drawn;
  };

  close() {
    this.#drawn?.stop();
  }

  async #draw(
    { partition, serve }: Pages,
    html: string,
    style: VisualStyle,
    { width, pictureHeight }: Parameters<DrawVisual>[1],
    signal: AbortSignal,
  ): Promise<VisualCheckResult> {
    const unseen = unseenView(partition, width, replyCut.desktop.height);
    const contents = unseen.view.webContents;
    const errors: PageError[] = [];
    let moreErrors = 0;
    let height = 0;
    let measured: { height: number; contentWidth: number } | undefined;
    let started = false;
    let prepare!: () => void;
    const prepared = new Promise<void>((resolve) => {
      prepare = resolve;
    });
    const served = serve(styledPage(html, style, prepared));
    contents.on("console-message", ({ level, message, lineNumber, sourceId }) => {
      if (level !== "error") return;
      if (errors.length === maxPageErrors) {
        moreErrors++;
        return;
      }
      const line = sourceId === served.url && lineNumber > 0 ? lineNumber : undefined;
      errors.push({ text: bound(message), line });
    });
    contents.on("preferred-size-changed", (_event, size) => {
      height = size.height;
    });
    let unwatch: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      const fault = new Promise<Fault>((resolve, reject) => {
        abort = () => reject(new Error("The check of a visual ended."));
        signal.addEventListener("abort", abort, { once: true });
        this.#drawn = { unseen, stop: abort };
        timer = setTimeout(() => {
          if (started) resolve("unresponsive");
          else reject(new Error("The page did not get its size in time."));
        }, drawMs);
        unwatch = this.#health.watch(contents, resolve);
        contents.on("will-frame-navigate", () => resolve("blocked"));
        contents.on("render-process-gone", () => resolve("stopped"));
        contents.on("unresponsive", () => resolve("unresponsive"));
        contents.on("did-fail-load", (_event, _code, _message, address, main) => {
          if (main) resolve(address === served.url ? "stopped" : "blocked");
        });
        contents.on("did-navigate", (_event, address) => {
          if (address !== served.url) return resolve("blocked");
          void Promise.all([
            showScheme(contents, style.scheme),
            startAt(contents, width, replyCut.desktop.height),
          ]).then(() => {
            started = true;
            prepare();
          }, reject);
        });
      });
      const picture = (async () => {
        const loaded = new Promise<void>((resolve) => {
          contents.once("did-finish-load", () => resolve());
        });
        contents.loadURL(served.url).catch(() => {});
        await loaded;
        await contents.insertCSS(replyStyle, { cssOrigin: "user" });
        await wait(settleMs);
        const contentWidth = Number(
          await inAppWorld(contents, "document.scrollingElement.scrollWidth"),
        );
        measured = {
          height: Math.min(Math.max(0, Math.ceil(height)), maxPagePixels),
          contentWidth: Math.min(contentWidth, maxPagePixels),
        };
        if (!pictureHeight) return null;
        const shown = Math.min(Math.max(1, measured.height), pictureHeight);
        return picturedPage(contents, style, width, shown);
      })().catch(() => null);
      const first = await Promise.race([
        picture.then((data) => ({ data })),
        fault.then((state) => ({ state })),
      ]);
      const seen = { scheme: style.scheme, errors, moreErrors };
      if ("state" in first && first.state === "unresponsive" && !contents.isDestroyed())
        contents.forcefullyCrashRenderer();
      if ("state" in first && !(measured && first.state === "unresponsive"))
        return { state: first.state, ...seen };
      if (!measured) return { state: "stopped", ...seen };
      return { state: "drawn", ...seen, ...measured, picture: "data" in first ? first.data : null };
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
      this.#drawn = undefined;
      unwatch?.();
      prepare();
      served.discard();
      if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false });
      unseen.window.destroy();
    }
  }
}

async function resize(contents: WebContents, width: number, height: number) {
  await contents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
}

/**
  Settles once the still empty page has the size. Chromium answers the resize before the page has
  it, and until then the page has the size of its window, which the screen can make smaller.
*/
async function startAt(contents: WebContents, width: number, height: number) {
  await resize(contents, width, height);
  for (;;) {
    const { cssLayoutViewport: size } = (await contents.debugger.sendCommand(
      "Page.getLayoutMetrics",
    )) as { cssLayoutViewport: { clientWidth: number; clientHeight: number } };
    if (size.clientWidth === width && size.clientHeight === height) return;
    await wait(sizeEveryMs);
  }
}

/** A picture of the page as it looks on the app's own background, which it lets through. */
export async function onAppBackground(
  contents: WebContents,
  style: VisualStyle,
  seen: NativeImage,
): Promise<NativeImage> {
  const [r, g, b] = (await inAppWorld(
    contents,
    `(() => {
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      context.fillStyle = ${JSON.stringify(style.colours["--bg"])};
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    })()`,
  )) as number[];
  return nativeImage.createFromBitmap(onColour(seen.toBitmap(), [b!, g!, r!]), seen.getSize());
}

async function picturedPage(
  contents: WebContents,
  style: VisualStyle,
  width: number,
  height: number,
): Promise<string | null> {
  await resize(contents, width, height);
  const { data } = (await contents.debugger.sendCommand("Page.captureScreenshot", {
    format: "png",
  })) as { data: string };
  const seen = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
  const picture = await onAppBackground(contents, style, seen);
  for (const quality of qualities) {
    const jpeg = picture.toJPEG(quality);
    if (jpeg.length <= maxPictureBytes) return jpeg.toString("base64");
  }
  return null;
}

/** Puts a colour behind pixels of four bytes each, the last their alpha, already multiplied in. */
function onColour(pixels: Buffer, colour: [number, number, number]) {
  for (let at = 0; at < pixels.length; at += 4) {
    const through = 1 - pixels[at + 3]! / 255;
    if (through === 0) continue;
    for (const [index, value] of colour.entries())
      pixels[at + index] = Math.min(255, Math.round(pixels[at + index]! + value * through));
    pixels[at + 3] = 255;
  }
  return pixels;
}
