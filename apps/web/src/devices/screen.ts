import { DevicePictures, type DeviceEnding, type DeviceInput } from "@whaleshark/protocol";
import { canDecode, ScreenDecoder } from "./decoder";
import type { DevicePort, ScreenMessage, ShownScreen } from "./source";

/** How often a stream or its decoder may break before single images take its place. */
const maxBreaks = 3;

export interface ScreenView {
  /** The size of the pictures that follow, in pixels. */
  size(width: number, height: number): void;
  drawn(isVideo: boolean, screen: ShownScreen): void;
  restarting?(): void;
  ended(reason: DeviceEnding | "refused", message?: string): void;
}

export interface OpenScreen {
  act(input: DeviceInput): void;
  close(): void;
}

/** Shows the screen of a device on a canvas until it is closed. */
export function showScreen(
  port: DevicePort,
  device: string,
  canvas: HTMLCanvasElement,
  view: ScreenView,
): OpenScreen {
  const context = canvas.getContext("2d", { alpha: false });
  let shown: ShownScreen | undefined;
  let isClosed = false;
  let breaks = 0;
  let attempt = 0;

  const draw = (image: CanvasImageSource, width: number, height: number, isVideo: boolean) => {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context?.drawImage(image, 0, 0);
    view.drawn(isVideo, shown!);
  };

  const start = () => {
    const own = ++attempt;
    const isCurrent = () => !isClosed && own === attempt;
    const pictures = new DevicePictures();
    let received = 0;
    let imageNumber = 0;
    let drawn = 0;
    const again = () => {
      if (!isCurrent()) return;
      view.restarting?.();
      shown?.close();
      decoder.close();
      if (++breaks <= maxBreaks * 2) return start();
      attempt++;
      view.ended("failed");
    };
    const decoder = new ScreenDecoder(
      (frame) => {
        drawn = ++imageNumber;
        draw(frame, frame.displayWidth, frame.displayHeight, true);
      },
      (isBroken) => {
        if (isBroken && ++breaks >= maxBreaks) again();
        else shown?.answer({ type: "renew" });
      },
    );
    const receive = (message: ScreenMessage) => {
      if (!isCurrent()) return;
      if (message === null) return queueMicrotask(again);
      if ("ended" in message) {
        attempt++;
        decoder.close();
        return view.ended(message.ended);
      }
      received += message.length;
      shown?.answer({ type: "confirm", received });
      let whole: ReturnType<DevicePictures["receive"]>;
      try {
        whole = pictures.receive(message);
      } catch {
        return again();
      }
      if (!whole) return;
      if ("width" in whole) {
        drawn = ++imageNumber;
        decoder.restart();
        return view.size(whole.width, whole.height);
      }
      if (!whole.isImage) return decoder.decode(whole);
      const number = ++imageNumber;
      createImageBitmap(new Blob([Uint8Array.from(whole.bytes)])).then((image) => {
        if (isCurrent() && number > drawn) {
          drawn = number;
          draw(image, image.width, image.height, false);
        }
        image.close();
      }, again);
    };
    const quality = canDecode() && breaks < maxBreaks ? "high" : "still";
    shown = port.show(device, quality, receive);
    void shown.reply.then((outcome) => {
      if (isCurrent() && !outcome.ok) view.ended("refused", outcome.failure.message);
    });
    closeDecoder = () => decoder.close();
  };
  let closeDecoder = () => {};
  start();
  return {
    act: (input) => shown?.act(input),
    close() {
      isClosed = true;
      shown?.close();
      closeDecoder();
    },
  };
}
