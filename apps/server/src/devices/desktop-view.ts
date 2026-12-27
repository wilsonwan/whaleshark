import { Worker } from "node:worker_threads";
import type { DesktopInput, DeviceInput, DeviceQuality } from "@whaleshark/protocol";
import { programBeside } from "../paths.ts";
import type { PictureLine } from "./picture-line.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

export class DesktopView {
  readonly #worker: Worker;
  readonly #keys = new Set<number>();
  #buttons = 0;
  clipboard = "";
  controls = false;
  #stopped = false;
  readonly #closed: Promise<void>;

  constructor(
    path: string,
    quality: DeviceQuality,
    line: PictureLine,
    keepClipboard: (text: string) => void,
    failed: () => void,
  ) {
    const worker = new Worker(programBeside(import.meta.url, "desktop-program"), {
      workerData: { path, quality },
    });
    this.#worker = worker;
    worker.on(
      "message",
      (message: string | { clipboard: string } | (ScreenSize & { bytes: Uint8Array })) => {
        if (typeof message === "string") return keepClipboard(message);
        if ("clipboard" in message) {
          this.clipboard = message.clipboard;
          return;
        }
        const { width, height, bytes } = message;
        if (this.#stopped) return;
        line.size({ width, height });
        line.picture({ isFull: true, isImage: true, time: performance.now() >>> 0, bytes });
      },
    );
    worker.on("error", () => {
      if (!this.#stopped) failed();
    });
    this.#closed = new Promise((resolve) =>
      worker.on("exit", () => {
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

  giveBack() {
    this.controls = false;
    this.#keys.clear();
    this.#buttons = 0;
    this.#worker.postMessage("release");
  }

  lower() {
    this.#worker.postMessage("low");
  }

  confirm() {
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
