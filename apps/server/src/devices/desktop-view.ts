import { Worker } from "node:worker_threads";
import type {
  DesktopInput,
  DeviceInput,
  DevicePicture,
  DevicePictureSize,
} from "@whaleshark/protocol";
import { programBeside } from "../paths.ts";
import type { DesktopWork } from "./desktop-program.ts";
import type { PictureLine } from "./picture-line.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

type SentPicture = DevicePictureSize & Pick<DevicePicture, "isFull" | "isImage" | "bytes">;

export class DesktopView {
  readonly #worker: Worker;
  readonly #line: PictureLine;
  /** The last picture, until the next one was asked for. */
  #sent: { isImage: boolean } | undefined;
  readonly #keys = new Set<number>();
  #buttons = 0;
  readonly #pastes: ((sent: boolean) => void)[] = [];
  clipboard = "";
  controls = false;
  #stopped = false;
  readonly #closed: Promise<void>;

  constructor(
    work: DesktopWork,
    line: PictureLine,
    keepClipboard: (text: string) => void,
    failed: () => void,
  ) {
    const worker = new Worker(programBeside(import.meta.url, "desktop-program"), {
      workerData: work,
    });
    this.#line = line;
    this.#worker = worker;
    worker.on("message", (message: boolean | string | { clipboard: string } | SentPicture) => {
      if (typeof message === "boolean") return this.#pastes.shift()?.(message);
      if (typeof message === "string") return keepClipboard(message);
      if ("clipboard" in message) {
        this.clipboard = message.clipboard;
        return;
      }
      const { width, height, screen, isFull, isImage, bytes } = message;
      if (this.#stopped) return;
      line.size({ width, height, ...(screen && { screen }) });
      line.picture({ isFull, isImage, time: performance.now() >>> 0, bytes });
      this.#sent = { isImage };
      this.confirm();
    });
    worker.on("error", () => {
      if (!this.#stopped) failed();
    });
    this.#closed = new Promise((resolve) =>
      worker.on("exit", () => {
        for (const done of this.#pastes) done(false);
        resolve();
        if (!this.#stopped) failed();
      }),
    );
  }

  get held() {
    return !!this.#buttons || this.#keys.size > 0;
  }

  act(input: DeviceInput | DesktopInput) {
    if (input.type === "keysym") {
      if (input.down) this.#keys.add(input.keysym);
      else this.#keys.delete(input.keysym);
    }
    if (input.type === "pointer") this.#buttons = input.buttons;
    if (input.type === "touch")
      this.#buttons = input.phase === "up" || input.phase === "cancel" ? 0 : 1;
    this.#worker.postMessage(input);
  }

  paste(text: string) {
    return new Promise<boolean>((resolve) => {
      this.#pastes.push(resolve);
      this.#worker.postMessage({ type: "paste", text });
    });
  }

  giveBack() {
    this.controls = false;
    this.#keys.clear();
    this.#buttons = 0;
    this.#worker.postMessage("release");
  }

  /** The client shows the whole desktop at this size, in pixels of its display. */
  shown({ width, height }: ScreenSize) {
    this.#worker.postMessage({ type: "shown", width, height });
  }

  lower() {
    this.#worker.postMessage("low");
  }

  /**
   * Asks for the next picture once the line has room for it. An image waits until the client has the
   * one before, and a video goes on while it is on its way.
   */
  confirm() {
    const { isIdle, hasRoom } = this.#line;
    if (!this.#sent || !(this.#sent.isImage ? isIdle : hasRoom)) return;
    this.#sent = undefined;
    this.#worker.postMessage("confirm");
  }
  renew() {
    this.#worker.postMessage("renew");
  }

  stop() {
    this.#stopped = true;
    this.#worker.postMessage("stop");
    return this.#closed;
  }
}
