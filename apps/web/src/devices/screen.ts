import {
  DevicePictures,
  type DeviceAnswer,
  type DeviceEnding,
  type DeviceInput,
} from "@whaleshark/protocol";
import { canDecode, ScreenDecoder } from "./decoder";
import type { DevicePort, ScreenMessage, ShownScreen } from "./source";

/** How often a stream or its decoder may break before single images take its place. */
const maxBreaks = 3;

export interface ScreenView {
  /** The size of the screen in the pictures that follow, in its own pixels. */
  size(width: number, height: number): void;
  drawn(isVideo: boolean, screen: ShownScreen): void;
  restarting?(): void;
  ended(reason: DeviceEnding | "refused", message?: string): void;
}

export interface OpenScreen {
  act(input: DeviceInput): void;
  /** Tells how large the whole screen is shown, in pixels of the display. */
  showAt(width: number, height: number): void;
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
  let canAct = false;
  const fingers = new Map<number, Extract<DeviceInput, { type: "touch" }>>();
  let breaks = 0;
  let attempt = 0;
  let isAttached = false;
  let place: Extract<DeviceAnswer, { type: "shown" }> | undefined;

  const draw = (image: CanvasImageSource, width: number, height: number, isVideo: boolean) => {
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context?.drawImage(image, 0, 0);
    canAct = isVideo;
    view.drawn(isVideo, shown!);
  };

  const start = () => {
    const own = ++attempt;
    const isCurrent = () => !isClosed && own === attempt;
    let received = 0;
    let imageNumber = 0;
    let drawn = 0;
    const again = () => {
      if (!isCurrent()) return;
      canAct = false;
      fingers.clear();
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
        else {
          if (!device.startsWith("desktop/")) pause();
          shown?.answer({ type: "renew" });
        }
      },
    );
    const pause = (notify = true) => {
      drawn = ++imageNumber;
      decoder.close();
      decoder.restart();
      canAct = false;
      for (const touch of fingers.values()) shown?.act({ ...touch, phase: "cancel" });
      fingers.clear();
      if (notify) view.restarting?.();
    };
    const pictures = new DevicePictures(pause);
    const receive = (message: ScreenMessage) => {
      if (!isCurrent()) return;
      if (message === null) return queueMicrotask(again);
      if ("ended" in message) {
        attempt++;
        decoder.close();
        canAct = false;
        return view.ended(message.ended);
      }
      let whole: ReturnType<DevicePictures["receive"]>;
      try {
        whole = pictures.receive(message);
      } catch {
        return again();
      }
      received += message.length;
      shown?.answer({ type: "confirm", received });
      if (!whole) return;
      if ("width" in whole) {
        if (!device.startsWith("desktop/")) pause(canAct);
        else {
          drawn = ++imageNumber;
          decoder.restart();
        }
        const { width, height } = whole.screen ?? whole;
        return view.size(width, height);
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
    isAttached = false;
    void shown.reply.then((outcome) => {
      if (!isCurrent()) return;
      if (!outcome.ok) return view.ended("refused", outcome.failure.message);
      isAttached = true;
      if (place) shown?.answer(place);
    });
    closeDecoder = () => decoder.close();
  };
  let closeDecoder = () => {};
  start();
  return {
    act(input) {
      if (isClosed || !canAct) return;
      if (input.type === "touch") {
        if (input.phase !== "down" && !fingers.has(input.finger)) return;
        if (input.phase === "up" || input.phase === "cancel") fingers.delete(input.finger);
        else fingers.set(input.finger, input);
      }
      shown?.act(input);
    },
    showAt(width, height) {
      place = { type: "shown", width, height };
      if (isAttached) shown?.answer(place);
    },
    close() {
      isClosed = true;
      shown?.close();
      closeDecoder();
    },
  };
}
